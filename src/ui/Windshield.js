import { GPU } from '../engine/gpu/GPU.js';
import { UniformBlock } from '../engine/gpu/Shader.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { Vector4 } from '../engine/math/index.js';
import { mulberry32 } from '../util/Noise.js';

// Shared by the outside view and the mechanical attitude indicator.
export function bankAngle( ac ) {

	// Bank is the smoothed fraction of the pilot's maximum turn rate.
	return Math.atan( ac.speed * ac.turn * ac.bank / 9.81 );

}

// A second, forward-facing camera. The sensor can slew, change magnification
// or switch to thermal without changing the view through the canopy.
export function cockpitPose( ac ) {

	const yaw = ac.hdg * Math.PI / 180;
	const roll = bankAngle( ac );
	return [ Math.sin( yaw ), - Math.cos( yaw ), Math.cos( roll ), Math.sin( roll ) ];

}

// Bake road coverage, street lighting and scattered house lights once.
// Use a private seed so the scenery never changes the mission RNG.
function streets( city ) {

	const n = 2048, scale = n / ( 2 * city.half );
	const c = new OffscreenCanvas( n, n ).getContext( '2d' );
	c.fillStyle = '#000';
	c.fillRect( 0, 0, n, n );
	c.translate( n / 2, n / 2 );
	c.scale( scale, scale );
	c.lineCap = c.lineJoin = 'round';
	const rand = mulberry32( 862 );
	for ( const road of city.map.roads ) {

		const major = road.width >= 10;
		c.strokeStyle = major ? '#ff2100' : '#a00600';
		c.lineWidth = road.width || 6;
		c.beginPath();
		for ( const [ x, z ] of road.pts ) c.lineTo( x, z );
		c.stroke();
		if ( ! major && rand() < 0.6 ) continue;
		const spacing = major ? 34 : 58;
		let next = rand() * spacing;
		for ( let i = 1; i < road.pts.length; i ++ ) {

			const [ x, z ] = road.pts[ i - 1 ], [ a, b ] = road.pts[ i ];
			const len = Math.hypot( a - x, b - z );
			for ( ; next < len; next += spacing ) {

				const px = x + ( a - x ) * next / len, pz = z + ( b - z ) * next / len;
				c.fillStyle = major ? '#ffff28' : '#adb711';
				c.fillRect( px - 2, pz - 2, 4, 4 );

			}
			next -= len;

		}

	}
	for ( const s of city.structures ) {

		if ( rand() < 0.8 ) continue;
		c.fillStyle = rand() < 0.78 ? '#008409' : '#0015ff';
		c.fillRect( s.x - 1.5, s.z - 1.5, 3, 3 );

	}
	const tex = new Texture( { label: 'canopy streets', width: n, height: n, format: 'rgba8unorm', mips: true,
		data: c.getImageData( 0, 0, n, n ).data } );
	generateMipmaps( tex );
	return tex;

}

export class Windshield {

	constructor( canvas, city, heights ) {

		this.context = canvas.getContext( 'webgpu' );
		this.context.configure( { device: GPU.device, format: GPU.format, alphaMode: 'opaque' } );
		this.heights = heights;
		this.roofs = new Texture( { label: 'canopy heights', width: heights.n, height: heights.n, format: 'r8unorm', mips: true } );
		const roads = streets( city );
		this.traffic = new OffscreenCanvas( 512, 512 ).getContext( '2d', { willReadFrequently: true } );
		this.moving = new Texture( { label: 'canopy traffic', width: 512, height: 512, format: 'rgba8unorm' } );
		this.nextTraffic = 0;
		this.params = new UniformBlock( 'CanopyParams', {
			eye: [ 'vec4f', new Vector4() ],
			pose: [ 'vec4f', new Vector4() ],
			light: [ 'vec4f', new Vector4() ],
			weather: [ 'vec4f', new Vector4() ],
			drift: [ 'vec4f', new Vector4() ],
		} );
		this.pass = new FullscreenPass( {
			label: 'Apache windshield', colorFormats: [ GPU.format ],
			bindings: { cabin: { uniform: this.params }, roofs: { texture: this.roofs }, streets: { texture: roads }, traffic: { texture: this.moving } },
			code: viewShader,
		} );

	}

	render( sensor, sun, vehicles, weather, drift ) {

		const hf = this.heights;
		if ( this.version !== hf.smooth.version ) {

			this.roofs.upload( hf.h );
			generateMipmaps( this.roofs );
			this.version = hf.smooth.version;

		}
		const p = this.params.fields, ac = sensor.ac;
		p.eye.value.set( ac.pos.x, ac.pos.y, ac.pos.z, 1 / ( hf.n * hf.cell ) );
		p.pose.value.set( ...cockpitPose( ac ) );
		p.light.value.set( sun.x, sun.y, sun.z, sensor.t );
		p.weather.value.set( weather.rain, weather.fog, weather.dust, weather.cloud );
		p.drift.value.set( drift.x, drift.z, 0, 0 );
		if ( sensor.t >= this.nextTraffic ) {

			this.nextTraffic = sensor.t + 0.12;
			const c = this.traffic;
			c.clearRect( 0, 0, 512, 512 );
			for ( const v of vehicles ) {

				if ( ! v.alive || v.parked || v.escaped ) continue;
				const front = Math.cos( v.yaw ) * ( ac.pos.x - v.position.x ) - Math.sin( v.yaw ) * ( ac.pos.z - v.position.z );
				c.fillStyle = front > 0 ? '#ff0000' : '#00ff00';
				c.fillRect( 255.5 + v.position.x / 8, 255.5 + v.position.z / 8, 1, 1 );

			}
			this.moving.upload( c.getImageData( 0, 0, 512, 512 ).data );

		}
		this.pass.render( { colorViews: [ this.context.getCurrentTexture().createView() ], clear: [ 0, 0, 0, 1 ] } );

	}

}

const viewShader = /* wgsl */`
// Beads form on the canopy, then stretch and slide down the glass.
fn canopyRain( p: vec2f, time: f32, intensity: f32 ) -> f32 {
	let cell = floor( p );
	let seed = fract( sin( dot( cell, vec2f( 31.3, 17.7 ) ) ) * 419.0 );
	let size = fract( seed * 37.213 );
	let age = fract( time * ( 0.16 + size * 0.3 ) + seed * 7.3 );
	let slide = smoothstep( 0.32, 1.0, age );
	let pos = fract( p ) - vec2f( 0.23 + 0.52 * fract( seed * 17.0 ) + 0.04 * sin( age * 9.0 ), 0.14 + size * 0.21 + slide * 0.5 );
	let scale = 0.44 + size * size * 0.55;
	let d = length( pos * vec2f( 1.0, 2.9 - slide * 1.6 ) ) / scale;
	let glint = smoothstep( -0.05, 0.05, pos.y - pos.x * 0.45 );
	let bead = ( 0.3 + glint ) * ( smoothstep( 0.025, 0.13, d ) - smoothstep( 0.13, 0.24, d ) );
	return ( bead - 0.55 * ( 1.0 - smoothstep( 0.02, 0.14, d ) ) ) *
		smoothstep( 0.0, 0.12, age ) * ( 1.0 - smoothstep( 0.77, 1.0, age ) ) * smoothstep( seed, seed + 0.13, intensity );
}
fn fragment( in: FSIn ) -> vec4f {
	// One wide rectilinear projection across every pane. The pilot looks
	// slightly below the horizon and the window frame stays fixed in the cabin.
	let screen = vec2f( in.uv.x * 1672.0 - 836.0, 32.0 - in.uv.y * 260.0 ) / 730.0;
	let forward = cabin.pose.xy;
	let right = vec2f( -forward.y, forward.x );
	let across = dot( screen, cabin.pose.zw );
	let rise = dot( screen, vec2f( -cabin.pose.w, cabin.pose.z ) );
	let az = forward + right * across;
	let ray = normalize( vec3f( az.x, rise, az.y ) );
	let heading = normalize( az );
	let sun = cabin.light.xyz;
	let drift = cabin.drift.xy;
	let night = 1.0 - smoothstep( -0.16, -0.015, sun.y );
	let twilight = 1.0 - smoothstep( 0.01, 0.24, abs( sun.y ) );
	let shine = sat( dot( ray, sun ) );
	let glow = pow( shine, 9.0 );
	let warm = vec3f( 1.0, 0.65, 0.35 );
	let horizon = mix( mix( vec3f( 0.88, 0.85, 0.81 ), vec3f( 0.82, 0.52, 0.35 ), twilight ),
		vec3f( 0.13, 0.15, 0.21 ), night ) + warm * glow * twilight * 0.39;
	let zenith = mix( vec3f( 0.33, 0.60, 0.84 ), vec3f( 0.009, 0.019, 0.052 ), max( night, twilight * 0.7 ) );
	var col = mix( horizon, zenith, 1.0 - exp( -max( ray.y, 0.0 ) * 4.2 ) );
	let cloudUV = ( ray.xz / max( ray.y + 0.055, 0.025 ) * 1200.0 - drift ) * 0.0012;
	let cloudBand = smoothstep( 0.07, 0.55, perlin2( cloudUV ) + perlin2( cloudUV * 2.6 ) * 0.27 );
	col = mix( col, horizon + vec3f( 0.09 ), cloudBand * smoothstep( 0.015, 0.18, ray.y ) * cabin.weather.w );

	// Layered ridges at the skyline. Directional noise is continuous across north.
	let ridge = 0.023 + perlin2( heading * 6.0 ) * 0.028 + perlin2( heading * 27.0 ) * 0.011
		+ perlin2( heading * 94.0 ) * 0.0035 + perlin2( heading * 271.0 ) * 0.0017;
	let farHill = 1.0 - smoothstep( ridge - 0.0015, ridge + 0.0015, ray.y );
	let nearHill = 1.0 - smoothstep( 0.0, 0.0025, ray.y - ridge * 0.4 + 0.012 - perlin2( heading * 12.0 ) * 0.009 );
	col *= 1.0 - ( farHill * 0.14 + nearHill * 0.12 ) * ( 1.0 + night );
	col += ( 1.0 - farHill ) * ( 1.0 - night ) * warm * ( 0.14 * glow + 0.55 * pow( shine, 450.0 ) + smoothstep( 0.99997, 0.99999, shine ) );

	if ( ray.y < -0.016 ) {
		let groundDist = cabin.eye.y / -ray.y;
		let ground = cabin.eye.xz + ray.xz * groundDist;
		// Continue the map past the edge of the simulated district. Bend the
		// adjoining streets outside it to break up repeated blocks at long range.
		let edge = max( abs( ground.x ), abs( ground.y ) ) * cabin.eye.w;
		let bends = smoothstep( 0.5, 0.95, edge ) * 170.0 * sin( ground.yx * 0.0018 );
		let uv = ( ground + bends ) * cabin.eye.w + 0.5;
		let lod = max( 0.0, log2( groundDist / 850.0 ) );
		let distant = smoothstep( 1150.0, 5100.0, groundDist );
		// Intersect the game's 1 m roof grid along the view ray. Each step
		// descends 1 m. At long range the mips merge small roofs into blocks.
		let stepUV = ray.xz * ( cabin.eye.w / -ray.y );
		var height = 0.0;
		var elevation = 0.0;
		for ( var i = 22; i > 0 && distant < 1.0; i-- ) {
			let h = textureSampleLevel( roofs, smpLinearMirror, uv - stepUV * f32( i ), lod ).r * 63.75;
			if ( h >= f32( i ) ) {
				height = h;
				elevation = f32( i );
				break;
			}
		}
		let hit = uv - elevation * stepUV;
		// Filter distant blocks as a whole. Individual walls and shadows are
		// smaller than a pixel out there and would flicker during a turn.
		let blocks = textureSampleLevel( roofs, smpLinearMirror, uv, lod + 1.5 ).r * 63.75;
		let street = textureSampleLevel( streets, smpLinearMirror, uv, lod );
		let district = textureSampleLevel( streets, smpLinearMirror, uv, lod + 3.0 );
		let shadow = textureSampleLevel( roofs, smpLinearMirror, hit + sun.xz * 9.0 * cabin.eye.w, lod + 0.45 ).r * 63.75;
		let shade = smoothstep( 1.5, 6.0, shadow - elevation );
		let roof = smoothstep( 0.0, 2.5, height );
		let wall = smoothstep( 0.9, 2.0, height - elevation );
		let stone = mix( vec3f( 0.68, 0.58, 0.48 ), vec3f( 0.44, 0.42, 0.40 ), street.r );
		let roofCol = vec3f( 0.77, 0.72, 0.64 ) * ( 0.88 + 0.18 * sat( height * 0.075 ) );
		let buildings = mix( stone, roofCol, roof ) * ( 1.0 - 0.33 * wall - 0.24 * shade );
		let average = mix( stone, vec3f( 0.63, 0.59, 0.54 ), sat( blocks * 0.3 ) );
		var town = mix( buildings, average, 0.22 + 0.78 * distant );
		let shadows = smoothstep( 0.03, 0.55, perlin2( ( ground - drift ) * 0.0012 ) );
		town *= 1.0 - ( 0.08 + 0.36 * cabin.weather.w ) * shadows * ( 1.0 - night );
		town *= 0.91 + 0.17 * perlin2( ground * 0.003 ) + 0.10 * perlin2( ground * 0.015 );
		town *= mix( vec3f( 1.0 ), vec3f( 0.69, 0.51, 0.44 ), twilight );
		town = mix( town, town * vec3f( 0.095, 0.135, 0.21 ), night );
		let lights = warm * ( street.g * 2.1 + district.g * 1.1 ) + vec3f( 0.7, 0.86, 1.0 ) * street.b * 1.7;
		town += lights * max( night, twilight * 0.72 );
		let cars = textureSampleLevel( traffic, smpLinearClamp, ground / 4096.0 + 0.5, 0.0 );
		let beams = cars.r * vec3f( 1.0, 0.95, 0.78 ) + cars.g * vec3f( 0.94, 0.18, 0.04 );
		town += ( 1.0 - roof ) * cars.a * mix( vec3f( -0.18 ), beams * 2.4, max( night, twilight ) );
		let haze = mix( 1.0 - exp( -groundDist * 0.000095 ), 1.0 - exp( -groundDist * 0.000053 ), night );
		town = mix( town, horizon, haze );
		col = mix( col, town, smoothstep( 0.016, 0.053, -ray.y ) );
	}
	// Tinted glass and slight falloff towards the side windows.
	let wx = cabin.weather.xyz;
	let mist = mix( vec3f( 0.61, 0.67, 0.72 ), vec3f( 0.82, 0.57, 0.33 ), wx.z ) * ( 1.0 - night * 0.82 );
	let air = dot( wx, vec3f( 0.42, 0.88, 0.74 ) );
	col = mix( col, mist, sat( air * ( 1.0 - 0.48 * abs( ray.y ) ) ) );
	if ( wx.x > 0.01 ) {
		let glass = in.uv * vec2f( 93.0, 5.0 );
		let beads = canopyRain( glass, cabin.light.w, wx.x ) + 0.55 * canopyRain( glass * 2.14, cabin.light.w * 1.25, wx.x );
		col += vec3f( 0.72, 0.88, 1.0 ) * beads * ( 0.23 + 0.21 * glow - 0.12 * night );
	}
	let flecks = smoothstep( 0.49, 0.69, perlin2( screen * 237.0 ) );
	let reflection = pow( sat( 1.0 - abs( screen.y + 0.19 + 0.06 * cos( screen.x * 7.0 ) ) ), 28.0 );
	col += warm * flecks * ( 0.024 + 0.13 * glow ) + vec3f( 0.04, 0.078, 0.04 ) * reflection * ( 0.28 + 0.5 * night );
	return vec4f( col * vec3f( 0.94, 0.985, 1.0 ) * ( 1.0 - 0.095 * screen.x * screen.x ), 1.0 );
}
`;

