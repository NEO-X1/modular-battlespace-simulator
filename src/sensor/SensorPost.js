import { GPU } from '../engine/gpu/GPU.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { ComputeKernel } from '../engine/gpu/Compute.js';
import { RenderTarget, StorageBuffer, Texture } from '../engine/gpu/Texture.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { Vector4 } from '../engine/math/index.js';

// The MTS-B video processing, after the renderer: the post chain renders into `input` (IR: linear
// thermal radiance, ungraded; EO: the graded daylight image), this turns it into the sensor feed on
// the canvas.
//
//  - automatic gain control (IR): a compute pass measures the frame (mean, spread, extremes on a
//    32 x 32 grid) and eases the display window [ lo, hi ] toward mean -2.4 / +3.2 sigma, never
//    narrower than the sensor's noise floor; level / gain offsets by the operator; a flash (blast)
//    kicks the window open and it recovers over a second or two
//  - optics: a little MTF softness, unsharp masking (the detail enhancement real feeds show), the
//    focus breathing after a field-of-view change
//  - detector: temporal noise that grows as the AGC stretches a flat scene, fixed row / column
//    pattern noise, a bright halo around saturated hot spots (blooming)
//  - display: white hot / black hot, vignette, frame persistence (the video encoder's smear), link
//    glitches (band tearing, macro blocks)
//
// One pass: two outputs, the canvas and the history (next frame's persistence).

export class SensorPost {

	constructor() {

		this.uniforms = new UniformBlock( 'SensorParams', {
			mode: [ 'f32', 1 ], // 1 IR, 0 EO
			mono: [ 'f32', 0 ], // EO: a monochrome day TV (the Apache's TADS)
			pol: [ 'f32', 0 ], // 1 black hot
			whiteout: [ 'f32', 0 ],
			remeter: [ 'f32', 0 ],
			noise: [ 'f32', 0.035 ],
			focus: [ 'f32', 0 ],
			sharp: [ 'f32', 0.7 ],
			glitch: [ 'f32', 0 ],
			motion: [ 'f32', 0 ],
			seed: [ 'f32', Math.random() * 10 ],
			time: [ 'f32', 0 ],
			weather: [ 'vec4f', new Vector4( 0, 0, 0, 0 ) ],
			persist: [ 'f32', 0.16 ],
			level: [ 'f32', 0 ], // operator: shifts the window (-0.5 .. 0.5 of its width)
			gain: [ 'f32', 1 ], // operator: narrows (>1) / widens the window
			kick: [ 'f32', 0 ], // AGC disturbance from a flash (opens the window), decays on the CPU
			flash: [ 'f32', 0 ], // short optical pulse, before gain recovery
			veil: [ 'f32', 0.3 ], // EO: atmospheric wash over the slant range (0 clear .. 1 thick), set per frame
			glare: [ 'f32', 0.35 ], // EO: sun / low-sun glare into the lens
			imp: [ 'vec4f', new Vector4( 0, 0, 0, 0 ) ], // impact block artefacts: px x, px y, radius px, strength (Vector4() defaults w to 1)
		}, { label: 'sensor' } );
		this.params = this.uniforms.fields;
		this.agc = new StorageBuffer( { label: 'sensorAGC', count: 1, type: 'vec4f', data: new Float32Array( [ 0.6, 1.4, 1, 0 ] ) } );
		this.input = null;
		this.history = [ 0, 1 ].map( ( i ) => new RenderTarget( 1, 1, { colors: [ 'rgba16float' ], label: 'sensorHistory' + i } ) );
		this._h = 0;
		this.width = 0;
		this.height = 0;
		// a placeholder until the first setSize (the passes are built against it)
		this.setSize( 1, 1 );

		const W = 256;
		let reduce = '';
		for ( let s = W / 2; s > 0; s >>= 1 ) reduce += /* wgsl */`
	if ( t < ${ s }u ) {
		sS[ t ] += sS[ t + ${ s }u ]; sQ[ t ] += sQ[ t + ${ s }u ];
		sMin[ t ] = min( sMin[ t ], sMin[ t + ${ s }u ] ); sMax[ t ] = max( sMax[ t ], sMax[ t + ${ s }u ] );
	}
	workgroupBarrier();`;

		this.agcKernel = new ComputeKernel( {
			label: 'sensor AGC',
			bindings: {
				sp: { uniform: this.uniforms },
				agcSrc: { texture: () => this.input },
				agcOut: { storage: this.agc, access: 'read_write' },
			},
			workgroupSize: [ W, 1, 1 ],
			code: /* wgsl */`
var<workgroup> sS: array<f32, ${ W }>;
var<workgroup> sQ: array<f32, ${ W }>;
var<workgroup> sMin: array<f32, ${ W }>;
var<workgroup> sMax: array<f32, ${ W }>;
@compute @workgroup_size( WG_X, 1, 1 )
fn main( @builtin( local_invocation_id ) lid: vec3u ) {
	let t = lid.x;
	let size = vec2f( textureDimensions( agcSrc ) );
	var s = 0.0; var q = 0.0; var mn = 1e9; var mx = -1e9;
	// outliers (fires, flashes) clipped to the previous window: a few saturated pixels must not
	// stretch the whole scene into black (real AGCs clip the top of the histogram the same way)
	let prev = agcOut[ 0 ];
	let reset = prev.w < 0.5 || sp.remeter > 0.5;
	let clipHi = select( prev.x + min( ( prev.y - prev.x ) * 1.6, 0.34 ), 1e9, reset );
	// 32 x 32 samples over the central 90 % of the frame, 4 per thread
	for ( var i = 0u; i < 4u; i++ ) {
		let idx = t * 4u + i;
		let g = vec2f( f32( idx % 32u ), f32( idx / 32u ) );
		let p = vec2i( ( 0.05 + 0.9 * ( g + 0.5 ) / 32.0 ) * size );
		let v = min( textureLoad( agcSrc, p, 0 ).r, clipHi );
		s += v; q += v * v; mn = min( mn, v ); mx = max( mx, v );
	}
	sS[ t ] = s; sQ[ t ] = q; sMin[ t ] = mn; sMax[ t ] = mx;
	workgroupBarrier();
${ reduce }
	if ( t == 0u ) {
		let n = 1024.0;
		let mean = sS[ 0 ] / n;
		let sd = sqrt( max( sQ[ 0 ] / n - mean * mean, 0.0 ) );
		// never narrower than ~1.5 K around 300 K (the noise floor would fill the screen)
		let span = max( sd * 5.6, 0.06 );
		var lo = max( sMin[ 0 ], mean - span * 0.43 );
		var hi = min( sMax[ 0 ] + span * 0.05, lo + span );
		hi = max( hi, lo + 0.06 );
		// Keep transient gain separate from the meter. Feeding it back into the
		// outlier limit lets hot smoke drive the window wider every frame.
		let cur = agcOut[ 0 ];
		let k = select( 1.0 - exp( - frame.dt * 2.8 ), 1.0, reset );
		agcOut[ 0 ] = vec4f( mix( cur.x, lo, k ), mix( cur.y, hi, k ), mean, 1.0 );
	}
}
`,
		} );

		this.pass = new FullscreenPass( {
			label: 'sensor composite',
			colorFormats: [ GPU.format, 'rgba16float' ],
			bindings: {
				sp: { uniform: this.uniforms },
				spSrc: { texture: () => this.input },
				spPrev: { texture: () => this.history[ this._h ^ 1 ].texture },
				spAgc: { storage: this.agc, access: 'read' },
			},
			code: /* wgsl */`
struct SensorOut {
	@location( 0 ) color: vec4f,
	@location( 1 ) hist: vec4f,
};
fn spHash( p: vec2f ) -> f32 { var p3 = fract( vec3f( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
fn spLoad( uv: vec2f ) -> vec3f { return textureSampleLevel( spSrc, smpLinearClamp, uv, 0.0 ).rgb; }

@fragment fn fs( in: FSIn ) -> SensorOut {
	var uv = in.uv;
	let res = vec2f( textureDimensions( spSrc ) );
	let fc = in.pos.xy;
	let fr = floor( sp.time * 24.0 );
	// Peripheral lens softness and a slight focus breath, with a stationary optical centre.
	let radius = dot( uv - 0.5, uv - 0.5 );
	uv -= ( uv - 0.5 ) * ( radius * 0.006 + sp.focus * 0.009 );
	if ( sp.motion > 0.04 ) {
		let block = floor( fc / 12.0 );
		let stress = smoothstep( 0.18, 1.0, sp.motion ) * smoothstep( 0.25, 0.95, spHash( block + floor( fr * 0.5 ) ) );
		let coarse = ( floor( uv * res / 3.0 ) * 3.0 + 1.5 ) / res;
		uv = mix( uv, coarse, stress * 0.65 );
	}
	// link glitches: tearing bands, frozen macro blocks
	if ( sp.glitch > 0.001 ) {
		let band = floor( uv.y * 36.0 );
		if ( spHash( vec2f( band, fr ) ) < sp.glitch * 0.35 ) { uv.x += ( spHash( vec2f( band, 7.0 + sp.seed ) ) - 0.5 ) * 0.05 * sp.glitch; }
		let blk = floor( uv * res / 8.0 );
		if ( spHash( blk + fr ) < sp.glitch * 0.08 ) { uv = ( blk * 8.0 + 4.0 ) / res; }
	}

	let px = 1.0 / res;
	let c = spLoad( uv );
	let b = ( spLoad( uv + vec2f( px.x, 0.0 ) ) + spLoad( uv - vec2f( px.x, 0.0 ) ) + spLoad( uv + vec2f( 0.0, px.y ) ) + spLoad( uv - vec2f( 0.0, px.y ) ) ) * 0.25;
	var big = vec3f( 0.0 );
	let rad = 3.0 + sp.focus * 10.0;
	for ( var k = 0; k < 12; k++ ) {
		let a = f32( k ) * 0.5236 + fract( sp.seed ) * 3.0;
		big += spLoad( uv + vec2f( cos( a ), sin( a ) ) * px * rad );
	}
	big /= 12.0;
	var s = mix( c, b, 0.3 + radius * 0.34 + sp.veil * 0.1 );
	s = mix( s, big, sp.focus * 0.85 );
	// Limit unsharp masking near saturated edges. Radiance can exceed the
	// display range by orders of magnitude and used to leave black outlines.
	let detail = s - big;
	let limit = select( 0.06, 0.012, sp.mode > 0.5 );
	s += detail * ( limit / ( abs( detail ) + limit ) ) * sp.sharp * ( 1.0 - sp.focus );

	// Veiling glare centred on the projected source. Sample the visible core
	// so a flash behind a building doesn't paint a bright disc on the wall.
	var flare = 0.0;
	if ( sp.flash > 0.001 ) {
		let delta = ( fc - sp.imp.xy ) / max( 1.0, sp.imp.z );
		let d2 = dot( delta, delta );
		let source = spLoad( sp.imp.xy / res ).r;
		let visible = select( smoothstep( 0.64, 0.97, source ), smoothstep( 1.2, 2.5, source ), sp.mode > 0.5 );
		flare = sp.flash * visible * ( 1.3 * exp( -9.0 * d2 ) + 0.4 * exp( -1.7 * d2 ) );
	}

	var col: vec3f;
	let dv = in.uv - 0.5;
	if ( sp.mode > 0.5 ) {
		let agc = spAgc[ 0 ];
		let span = agc.y - agc.x;
		let base = span / max( sp.gain, 0.05 );
		let lo = agc.x + ( span - base ) * 0.5 + sp.level * span;
		let w = max( base * ( 1.0 + sp.kick * 1.65 ), 1e-4 );
		let bleed = max( ( big.r - lo ) / w - 1.0, 0.0 );
		let signal = max( 0.0, ( s.r - lo ) / w + 0.24 * bleed / ( bleed + 2.0 ) );
		// Roll highlights into saturation while keeping mid-tone contrast.
		var v = min( signal, 0.78 ) + 0.22 * ( 1.0 - exp( -max( 0.0, signal - 0.78 ) / 0.22 ) );
		v = min( 1.0, v + flare );
		v = pow( v, 0.92 );
		// detector noise: stronger as the window narrows
		let amp = sp.noise * clamp( 0.16 / max( w, 1e-4 ), 0.6, 2.5 );
		var n = ( spHash( fc + fract( sp.time * 13.7 ) * 517.0 ) - 0.5 ) * amp;
		n += ( spHash( floor( fc * 0.5 ) + fract( sp.time * 7.1 ) * 331.0 ) - 0.5 ) * amp * 0.6;
		let fpn = ( spHash( vec2f( floor( fc.x ), 3.7 + sp.seed ) ) - 0.5 ) * 0.007 + ( spHash( vec2f( 11.3 + sp.seed, floor( fc.y ) ) ) - 0.5 ) * 0.004;
		v += n + fpn;
		if ( sp.pol > 0.5 ) { v = 1.0 - v; }
		v *= 1.0 - dot( dv, dv ) * 0.32;
		col = vec3f( clamp( v, 0.0, 1.0 ) );
	} else {
		// daylight TV: kilometres of dusty air wash the picture out (lifted blacks, a warm-grey veil,
		// lost saturation); the link's chroma is subsampled (colour bleeds across edges) and noisier
		// than luma; low sun puts a glare across the lens
		let lum = dot( s, vec3f( 0.299, 0.587, 0.114 ) );
		let lumB = dot( big, vec3f( 0.299, 0.587, 0.114 ) );
		var chroma = mix( s - lum, big - lumB, 0.39 + sp.motion * 0.37 );
		let v = sp.veil;
		chroma *= 1.0 - v * 0.55;
		var tv = vec3f( lum ) + chroma;
		let veilCol = vec3f( 0.66, 0.64, 0.6 );
		tv = mix( tv, veilCol, v * 0.31 );
		tv = mix( vec3f( dot( tv, vec3f( 0.33 ) ) ), tv, 0.96 - v * 0.16 );
		// lens glare: a soft wash that is stronger toward the top of the frame
		tv += sp.glare * ( 0.08 + 0.1 * ( 0.5 - in.uv.y ) ) * vec3f( 1.0, 0.96, 0.9 );
		tv *= 1.0 - 0.28 * sp.kick;
		tv += flare * vec3f( 0.9, 0.75, 0.55 );
		// encoder noise: luma fine, chroma coarse (blocks of 2 px) and coloured
		let nl = ( spHash( fc + fract( sp.time * 13.7 ) * 517.0 ) - 0.5 ) * sp.noise * 0.45;
		let c2 = floor( fc * 0.5 );
		let nc = vec3f( spHash( c2 + fract( sp.time * 9.3 ) * 211.0 ), spHash( c2 + 17.0 + fract( sp.time * 5.7 ) * 149.0 ), spHash( c2 + 41.0 + fract( sp.time * 7.9 ) * 97.0 ) ) - 0.5;
		tv += nl + nc * sp.noise * 0.5;
		// a touch of the slight contrast loss of a long lens, then the vignette
		// a monochrome camera (the Apache's TADS day TV): luma only, its noise too
		if ( sp.mono > 0.5 ) { tv = vec3f( dot( tv, vec3f( 0.299, 0.587, 0.114 ) ) ); }
		tv = mix( tv, vec3f( 0.5 ), 0.06 );
		col = clamp( tv, vec3f( 0.0 ), vec3f( 1.0 ) ) * ( 1.0 - dot( dv, dv ) * 0.25 );
	}

	// persistence (the video link's smear)
	let prev = textureSampleLevel( spPrev, smpLinearClamp, in.uv, 0.0 ).rgb;
	col = mix( col, prev, sp.persist * ( 1.0 - min( 1.0, flare ) ) );
	// impact: the encoder drops blocks around a blast
	// (thresholds, never a degenerate smoothstep: at rest the radius is 0, and smoothstep( 0, 0, d )
	// divides by zero; with the compiler's fast math that leaked dropped blocks into every frame)
	if ( sp.imp.w > 0.001 ) {
		let bp = floor( fc / 8.0 );
		let dd = length( bp * 8.0 + 4.0 - sp.imp.xy );
		let rad = max( sp.imp.z, 4.0 );
		let pr = sp.imp.w * ( 1.0 - smoothstep( rad * 0.4, rad * 1.25, dd ) ) * 0.19;
		let r = spHash( bp * 1.37 + vec2f( fr * 3.1, sp.seed ) );
		if ( r < pr ) {
			col = mix( col, textureSampleLevel( spPrev, smpLinearClamp, ( bp * 8.0 + 4.0 ) / res, 0.0 ).rgb, 0.3 );
		}
	}

	// Dust and moisture scatter light along the view. The detector keeps
	// more contrast in IR. Keep the overlay and the next frame's history clean.
	var display = col;
	if ( sp.weather.w > 0.001 ) {
		let ir = sp.mode > 0.5;
		let haze = mix( vec3f( 0.56, 0.61, 0.65 ), vec3f( 0.78, 0.57, 0.35 ), sp.weather.z );
		let tint = select( haze, vec3f( 0.6 ), sp.mono > 0.5 );
		let veil = select( tint * ( 0.45 + 0.55 * clamp( sp.glare * 4.0, 0.0, 1.0 ) ), vec3f( 0.48 ), ir );
		display = mix( col, veil, sp.weather.w * select( 0.52, 0.28, ir ) );
	}
	var o: SensorOut;
	// Saturate the display after polarity and leave the history clean for recovery.
	o.color = vec4f( mix( display, vec3f( 1.0 ), sp.whiteout ), 1.0 );
	o.hist = vec4f( col, 1.0 );
	return o;
}
`,
		} );

	}

	// the texture the post chain renders into (canvas size)
	setSize( w, h ) {

		if ( w === this.width && h === this.height ) return;
		this.width = w;
		this.height = h;
		this.input = new Texture( { label: 'sensorInput', width: w, height: h, format: 'rgba16float', usage: [ 'sample', 'render' ] } );
		for ( const r of this.history ) r.setSize( w, h );

	}

	render() {

		if ( this.params.mode.value > 0.5 ) this.agcKernel.dispatch( [ 1, 1, 1 ] );
		this._h ^= 1;
		const out = GPU.context.getCurrentTexture().createView();
		this.pass.render( { colorViews: [ out, this.history[ this._h ].texture ], clear: [ 0, 0, 0, 1 ] } );

	}

}
