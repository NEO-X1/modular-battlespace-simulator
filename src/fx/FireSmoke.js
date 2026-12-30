import { Material } from '../engine/render/Material.js';
import { Mesh } from '../engine/scene/Mesh.js';
import { PlaneGeometry } from '../engine/geometry/index.js';
import { ShaderModule, UniformBlock } from '../engine/gpu/Shader.js';
import { StorageBuffer } from '../engine/gpu/Texture.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';
import { Color, Vector2, Vector3, Vector4 } from '../engine/math/index.js';
import { thermalModule } from '../thermal/Thermal.js';

// Fire and smoke: smoke columns (the big black plumes over the city, and the smoke from every fire),
// flames and embers, and a flickering light per fire (LocalLights, burning by day too).
//
// Particles are stateless: each is a camera-facing quad whose position, size and colour are functions
// of time and its index (no simulation, no CPU work per particle). Emitters live in a uniform array;
// instance i belongs to emitter floor( i / PER ). Smoke is premultiplied-blended, soft against the
// opaque depth (no hard intersections with walls and the street), lit by the sun through a fake sphere
// normal with a forward-scattering lobe and by the sky; the base of a column above a fire glows. Flames
// are additive (HDR, they bloom).
//
//   fx.addSmoke( position, { radius, height, darkness, density, follow, life } ) -> handle
//   fx.addFire( position, { size, smoke: true, follow, life } ) -> handle (+ a light when `lights` is given)
// A handle's size / intensity (smoke: radius, height, darkness, density) may be changed any time: a fire that grows
// and burns down.
//   fx.remove( handle ), fx.update( windDir, windSpeed, dt )
// Handles are repacked every frame: `follow` (anything with a position) moves the emitter with it,
// `life` (s) fades it out and removes it.

// enough for the city's own fires and every target a sortie can destroy (each vehicle fire has its smoke)
const SMOKE_MAX = 64, SMOKE_PER = 120;
const FIRE_MAX = 48, FIRE_PER = 56;
// the roofs (HeightField.smooth: highest roof per 4 m cell, widened and blurred), for the columns to ride over
const HMAX = 700 * 700;

const v4s = ( n ) => Array.from( { length: n }, () => new Vector4( 0, 0, 0, 0 ) );

export class FireSmoke {

	constructor( { depthTexture, lights = null, clouds = null } ) {

		this.lights = lights;
		this.uniforms = new UniformBlock( 'FireSmokeParams', {
			smokeA: [ `vec4f[${ SMOKE_MAX }]`, v4s( SMOKE_MAX ) ], // xyz base, w base radius (m)
			smokeB: [ `vec4f[${ SMOKE_MAX }]`, v4s( SMOKE_MAX ) ], // x height (m), y darkness, z density, w seed
			smokeAge: [ `vec4f[${ SMOKE_MAX }]`, v4s( SMOKE_MAX ) ], // x seconds since ignition
			fireA: [ `vec4f[${ FIRE_MAX }]`, v4s( FIRE_MAX ) ], // xyz base, w flame size (m)
			fireB: [ `vec4f[${ FIRE_MAX }]`, v4s( FIRE_MAX ) ], // x intensity, y seed
			wind: [ 'vec2f', new Vector2( 0.8, 0.3 ) ], // drift direction x strength
			smokeCount: [ 'f32', 0 ],
			fireCount: [ 'f32', 0 ],
			hgrid: [ 'vec4f', new Vector4( 0, 0, 0, 0 ) ], // roofs grid: x0, z0, 1 / cell, n (0: none yet)
		}, { label: 'fireSmoke' } );
		this.hBuffer = new StorageBuffer( { label: 'fireSmokeRoofs', count: HMAX, type: 'f32' } );
		const U = this.uniforms.fields;
		this.U = U;
		this.smokes = [];
		this.fires = [];

		const hasClouds = !! ( clouds && ( clouds.shadowModule || clouds.module ) );
		const params = new ShaderModule( {
			name: 'fireSmokeParams', deps: [ commonModule ], uniforms: this.uniforms, uniformName: 'fx',
			code: /* wgsl */`
fn fxHash3( n: f32 ) -> vec3f { return fract( sin( vec3f( n, n + 17.13, n + 43.71 ) ) * vec3f( 43758.5453, 22578.1459, 19642.3490 ) ); }
fn fxPhaseHG( cosT: f32, g: f32 ) -> f32 { return ( ( 1.0 - g * g ) / ( 4.0 * PI ) ) / pow( max( 1.0 + g * g - cosT * 2.0 * g, 1e-4 ), 1.5 ); }
// camera-facing frame at P
fn fxRight( Vd: vec3f ) -> vec3f { return normalize( cross( vec3f( 0.0, 1.0, 0.0 ), Vd ) + vec3f( 1e-5, 0.0, 0.0 ) ); }
fn fxViewZ( P: vec3f ) -> f32 { return dot( P - frame.cameraPos, - vec3f( frame.view[ 0 ][ 2 ], frame.view[ 1 ][ 2 ], frame.view[ 2 ][ 2 ] ) ); }
// the roof height around xz (bilinear over the smoothed grid; 0 where there is none)
fn fxRoof( xz: vec2f ) -> f32 {
	let n = fx.hgrid.w;
	if ( n < 2.0 ) { return 0.0; }
	let g = ( xz - fx.hgrid.xy ) * fx.hgrid.z - 0.5;
	let i0 = clamp( floor( g ), vec2f( 0.0 ), vec2f( n - 2.0 ) );
	let f = clamp( g - i0, vec2f( 0.0 ), vec2f( 1.0 ) );
	let N = u32( n );
	let k = u32( i0.y ) * N + u32( i0.x );
	return mix( mix( fxH[ k ], fxH[ k + 1u ], f.x ), mix( fxH[ k + N ], fxH[ k + N + 1u ], f.x ), f.y );
}
`,
		} );

		// ---------------------------------------------------------------- smoke
		this.smokeMaterial = new Material( {
			name: 'smoke',
			modules: [ commonModule, params, thermalModule, hasClouds && ( clouds.shadowModule || clouds.module ) ].filter( Boolean ),
			lit: false,
			transparent: true,
			depthWrite: false,
			side: 'double',
			blending: 'premultiplied',
			velocityWeight: 0,
			textures: { fxDepth: depthTexture },
			storage: { fxH: this.hBuffer },
			varyings: { vSm: 'vec4f', vSm2: 'vec4f', vUV: 'vec2f' },
			vertex: /* wgsl */`
	let id = f32( v.instance );
	let e = floor( id / ${ SMOKE_PER }.0 );
	let k = id - e * ${ SMOKE_PER }.0;
	let ei = u32( e );
	let A = fx.smokeA[ min( ei, ${ SMOKE_MAX - 1 }u ) ];
	let Bp = fx.smokeB[ min( ei, ${ SMOKE_MAX - 1 }u ) ];
	let H = Bp.x; let dark = Bp.y; let dens = Bp.z; let seed = Bp.w;
	let live = e < fx.smokeCount && k < ${ SMOKE_PER }.0 * dens;
	let h = fxHash3( k * 0.7311 + seed * 13.7 );
	let h2 = fxHash3( k * 1.917 + seed * 3.1 + 5.0 );
	// two in five puffs only make the lower fifth of the column, over and over: the base, just over the fire,
	// is dense (the rest of the column thins as it spreads)
	let low = fract( h.x * 13.17 + h2.y * 7.31 ) < 0.4;
	let span = select( 1.0, 0.22, low );
	let life = mix( 16.0, 28.0, h.x ) * ( 0.5 + H / 140.0 ) * span;
	// Use the age of this source. Changing the plume height used to re-phase
	// every puff by the entire mission time and spawn a mature plume at once.
	let elapsed = fx.smokeAge[ min( ei, ${ SMOKE_MAX - 1 }u ) ].x;
	let u = fract( elapsed / life + h.y );
	let born = smoothstep( 0.0, 0.45, elapsed - u * life );
	let age = u * span;
	let r0 = A.w;
	// rises fast, slows; spreads with height; the wind bends the column more the higher it gets
	let rise = H * ( 1.0 - pow( 1.0 - age, 1.7 ) );
	let spread = r0 * ( 0.5 + age * 3.2 );
	let ang = h.z * 6.2832 + age * 1.3;
	let wob = vec3f( cos( ang ), 0.0, sin( ang ) ) * spread * ( 0.35 + h2.x * 0.6 );
	let drift = vec3f( fx.wind.x, 0.0, fx.wind.y ) * ( pow( age, 1.4 ) * H * 0.7 );
	var p = A.xyz + vec3f( 0.0, rise + r0 * 0.3, 0.0 ) + wob + drift;
	let size = r0 * ( 0.9 + age * 3.2 ) * ( 0.75 + 0.5 * h2.y );
	// over the roofs, not through the walls: once it has left the fire, a puff rides up over a building in its way
	p.y = max( p.y, mix( p.y, fxRoof( p.xz ) + size * 0.35, smoothstep( 0.015, 0.1, age ) ) );
	let a = born * smoothstep( 0.0, 0.03, age ) * pow( 1.0 - age, 1.3 ) * mix( 0.5, 0.88, dark ) * select( 1.0, smoothstep( 1.0, 0.55, u ), low );

	let toCam = frame.cameraPos - p;
	let dist = max( length( toCam ), 0.05 );
	let Vd = toCam / dist;
	let right = fxRight( Vd );
	let up = cross( Vd, right );
	// each puff turns slowly
	let rot = h2.z * 6.2832 + age * ( h2.x - 0.5 ) * 2.0;
	let cr = cos( rot ); let sr = sin( rot );
	let c = v.position.xy;
	let cRot = vec2f( c.x * cr - c.y * sr, c.x * sr + c.y * cr );
	let world = p + right * ( cRot.x * size ) + up * ( cRot.y * size );
	var vis = 1.0;
${ hasClouds ? '\tvis = cloudsShadow( p.xz );' : '' }
	o.vSm = vec4f( a * select( 0.0, 1.0, live ), dark, age, seed + k * 0.37 );
	o.vSm2 = vec4f( vis, size, fxViewZ( p ), 0.0 );
	o.vUV = c;
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), world, live && a > 1e-3 );
	v.worldNormal = Vd;
	v.prevWorldPos = v.worldPos;
`,
			surface: /* wgsl */`
	let uv = in.vs.vUV;
	let r2 = dot( uv, uv );
	if ( r2 > 1.0 || in.vs.vSm.x < 1e-3 ) { discard; }
	let dark = in.vs.vSm.y; let age = in.vs.vSm.z; let sd = in.vs.vSm.w;
	// billows: two octaves of noise that churn slowly
	let n = perlin3( vec3f( uv * 1.6 + sd, frame.time * 0.04 + sd ) ) * 0.65 + perlin3( vec3f( uv * 3.7 - sd, frame.time * 0.07 ) ) * 0.35;
	let dens = sat( ( 1.0 - r2 ) * 1.25 - 0.3 + n * 0.75 );
	// soft against the opaque scene
	let dS = viewDepth( textureLoad( fxDepth, vec2i( in.pixel ), 0 ) );
	let soft = sat( ( dS - fxViewZ( in.P ) ) / max( in.vs.vSm2.y * 0.6, 0.3 ) );
	let near = smoothstep( 0.6, 4.0, length( in.P - frame.cameraPos ) );
	let a = in.vs.vSm.x * dens * soft * near;
	if ( a < 2e-3 ) { discard; }
	// fake sphere normal for the puff, sun and sky light
	let Vd = normalize( frame.cameraPos - in.P );
	let right = fxRight( Vd );
	let up = cross( Vd, right );
	let Nf = normalize( right * uv.x + up * uv.y + Vd * sqrt( max( 1.0 - r2, 0.0 ) ) );
	let L = frame.sunDir;
	let cosT = - dot( Vd, L );
	let lambert = sat( dot( Nf, L ) * 0.55 + 0.45 );
	let alb = mix( vec3f( 0.46, 0.45, 0.43 ), vec3f( 0.055, 0.05, 0.048 ), dark );
	let sun = frame.sunColor * in.vs.vSm2.x * ( lambert * 0.45 + fxPhaseHG( cosT, 0.55 ) * mix( 2.2, 0.8, dark ) * dens );
	var col = alb * ( sun + frame.skyIrradiance * ( 0.65 + 0.35 * Nf.y ) );
	// the base of a column over a fire glows (only in the flames: a few metres)
	col += vec3f( 1.0, 0.42, 0.12 ) * smoothstep( 0.035, 0.0, age ) * dark * 1.2;
	s.albedo = col * a;
	s.alpha = a;
`,
			output: /* wgsl */`
	if ( thermal.mode > 0.5 ) {
		// hot only just over the fire (the plume mixes with the air within metres), then near the air temperature
		let a = s.alpha * mix( 0.1, 0.45, smoothstep( 0.12, 0.0, in.vs.vSm.z ) * in.vs.vSm.y );
		let T = thermal.airK + 3.0 + 130.0 * pow( smoothstep( 0.08, 0.0, in.vs.vSm.z ), 1.5 ) * in.vs.vSm.y;
		r.color = vec4f( vec3f( thB( T ) * a ), a );
	} else {
		r.color = vec4f( s.albedo, s.alpha );
	}
`,
		} );

		// ---------------------------------------------------------------- flames + embers
		this.fireMaterial = new Material( {
			name: 'fire',
			modules: [ commonModule, params, thermalModule ],
			lit: false,
			transparent: true,
			depthWrite: false,
			side: 'double',
			blending: 'add',
			velocityWeight: 0,
			textures: { fxDepth: depthTexture },
			storage: { fxH: this.hBuffer },
			varyings: { vF: 'vec4f', vUV: 'vec2f', vF2: 'vec2f' },
			vertex: /* wgsl */`
	let id = f32( v.instance );
	let e = floor( id / ${ FIRE_PER }.0 );
	let k = id - e * ${ FIRE_PER }.0;
	let ei = u32( e );
	let A = fx.fireA[ min( ei, ${ FIRE_MAX - 1 }u ) ];
	let Bp = fx.fireB[ min( ei, ${ FIRE_MAX - 1 }u ) ];
	let S = A.w; let seed = Bp.y;
	let live = e < fx.fireCount;
	let h = fxHash3( k * 0.913 + seed * 7.7 );
	let h2 = fxHash3( k * 2.31 + seed * 1.3 + 9.0 );
	let ember = k < 10.0;
	let life = select( mix( 0.45, 1.0, h.x ), mix( 1.8, 3.5, h.x ), ember );
	let age = fract( Bp.z / life + h.y );
	let born = smoothstep( 0.0, 0.12, Bp.z - age * life );
	// puffing: a fire's flames swell and neck down at ~1.68 / sqrt( D ) Hz (D the burning area's width, m), the
	// bulge rising through them
	let puff = 0.5 + 0.5 * sin( frame.time * 6.2832 * 1.68 / sqrt( max( S * 2.2, 0.4 ) ) - age * 2.5 + seed * 6.0 );
	let jitter = vec3f( h.z - 0.5, 0.0, h2.x - 0.5 ) * S * 0.9;
	let flick = vec3f( sin( frame.time * 7.0 + k ), 0.0, cos( frame.time * 5.3 + k * 1.7 ) ) * 0.08 * S * age;
	let flame = A.xyz + jitter * ( 1.0 - age * 0.6 ) + vec3f( 0.0, age * S * 1.9 * mix( 0.78, 1.28, puff ), 0.0 ) + flick;
	let swirl = vec3f( sin( age * 9.0 + h.z * 6.3 ), 0.0, cos( age * 7.0 + h2.y * 6.3 ) ) * 0.6 * age;
	let emb = A.xyz + jitter * 0.6 + vec3f( 0.0, age * S * 6.0, 0.0 ) + swirl + vec3f( fx.wind.x, 0.0, fx.wind.y ) * age * 2.0;
	let p = select( flame, emb, ember );
	let size = select( S * 0.42 * ( 1.0 - age * 0.55 ) * ( 0.6 + 0.6 * h2.y ) * mix( 0.85, 1.18, puff ), 0.025, ember );
	let a = select( smoothstep( 0.0, 0.12, age ) * pow( 1.0 - age, 1.2 ), ( 1.0 - age ) * step( 0.5, h2.z ), ember ) * Bp.x * born;

	let toCam = frame.cameraPos - p;
	let Vd = toCam / max( length( toCam ), 0.05 );
	let right = fxRight( Vd );
	let up = cross( Vd, right );
	let c = v.position.xy;
	// flames stretch upward
	let world = p + right * ( c.x * size ) + up * ( c.y * size * select( 1.9, 1.0, ember ) );
	o.vF = vec4f( a, age, select( 0.0, 1.0, ember ), seed + k * 0.53 );
	o.vF2 = vec2f( size, fxViewZ( p ) );
	o.vUV = c;
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), world, live && a > 1e-3 );
	v.worldNormal = Vd;
	v.prevWorldPos = v.worldPos;
`,
			surface: /* wgsl */`
	let uv = in.vs.vUV;
	let a0 = in.vs.vF.x; let age = in.vs.vF.y; let ember = in.vs.vF.z > 0.5; let sd = in.vs.vF.w;
	var shape: f32;
	var core = 0.0;
	if ( ember ) {
		shape = exp( - dot( uv, uv ) * 4.0 );
	} else {
		// a tongue of flame: two octaves of noise scrolling up faster than the flame rises (the turbulence licks
		// at its edges), bent sideways by a slower one; a crisp luminous outline narrowing to a tip, a hotter core
		let t = frame.time;
		let w = perlin3( vec3f( uv * vec2f( 1.4, 0.9 ) + sd, t * 0.9 + sd ) ) * 0.35;
		let n = perlin3( vec3f( uv.x * 2.4 + w + sd, uv.y * 1.7 - t * 3.4, sd + t * 0.7 ) ) * 0.7
			+ perlin3( vec3f( uv.x * 5.5 - w + sd * 2.0, uv.y * 4.0 - t * 6.5, sd * 3.0 + t * 1.3 ) ) * 0.3;
		let q = vec2f( uv.x * ( 1.15 + max( uv.y, 0.0 ) * 0.9 ), uv.y * 0.75 + 0.2 );
		let body = 1.0 - length( q ) + n * 0.55 - 0.12;
		shape = smoothstep( 0.0, 0.2, body );
		core = smoothstep( 0.22, 0.55, body );
	}
	let dS = viewDepth( textureLoad( fxDepth, vec2i( in.pixel ), 0 ) );
	let soft = sat( ( dS - fxViewZ( in.P ) ) / max( in.vs.vF2.x * 0.5, 0.1 ) );
	// colour temperature: white-yellow core, orange skin, deep red tips as it cools
	let skin = mix( vec3f( 1.0, 0.42, 0.08 ) * 4.5, vec3f( 1.0, 0.82, 0.5 ) * 10.0, core );
	let hot = mix( skin, vec3f( 1.0, 0.34, 0.05 ) * 3.5, smoothstep( 0.15, 0.6, age ) * ( 1.0 - core * 0.6 ) );
	let col = select( mix( hot, vec3f( 0.6, 0.08, 0.01 ) * 1.5, smoothstep( 0.6, 1.0, age ) ), vec3f( 1.0, 0.5, 0.15 ) * 12.0, ember );
	let a = a0 * shape * soft;
	if ( a < 1e-3 ) { discard; }
	s.albedo = col * a;
	s.alpha = 0.0;
`,
			output: 'r.color = vec4f( select( s.albedo, vec3f( luminance( s.albedo ) * 3.0 ), thermal.mode > 0.5 ), 0.0 );',
		} );

		const mk = ( mat, count, name, order ) => {

			const geo = new PlaneGeometry( 2, 2 );
			geo.instanceCount = count;
			const mesh = new Mesh( geo, mat );
			mesh.name = name;
			mesh.frustumCulled = false;
			mesh.renderOrder = order;
			mesh.layers.set( LAYERS.TRANSPARENT );
			return mesh;

		};

		this.smokeMesh = mk( this.smokeMaterial, SMOKE_MAX * SMOKE_PER, 'smoke', 22 );
		this.fireMesh = mk( this.fireMaterial, FIRE_MAX * FIRE_PER, 'fire', 23 );

	}

	// the roofs the columns ride over (HeightField; again after a building comes down)
	setHeights( hf ) {

		const S = hf.smooth;
		if ( ! S.data || S.n * S.n > HMAX ) return;
		this.hBuffer.write( S.data );
		this.U.hgrid.value.set( S.x0, S.z0, 1 / S.cell, S.n );

	}

	addTo( scene ) {

		scene.add( this.smokeMesh );
		scene.add( this.fireMesh );

	}

	// radius: base radius (m); height: column height (m); darkness 0 (grey smoulder) .. 1 (black oil smoke)
	addSmoke( position, { radius = 2, height = 60, darkness = 0.8, density = 1 } = {} ) {

		const i = this.smokes.length;
		if ( i >= SMOKE_MAX ) return null;
		const U = this.U;
		U.smokeA.value[ i ].set( position.x, position.y, position.z, radius );
		U.smokeB.value[ i ].set( height, darkness, Math.min( 1, density ), Math.random() * 100 );
		U.smokeCount.value = i + 1;
		const s = { position: position.clone(), radius, height, darkness, density: Math.min( 1, density ), seed: U.smokeB.value[ i ].w, follow: null, offset: new Vector3(), life: Infinity, age: 0 };
		this.smokes.push( s );
		return s;

	}

	addFire( position, { size = 1, intensity = 1, smoke = true, smokeHeight = 30 } = {} ) {

		const i = this.fires.length;
		if ( i >= FIRE_MAX ) return null;
		const U = this.U;
		U.fireA.value[ i ].set( position.x, position.y, position.z, size );
		U.fireB.value[ i ].set( intensity, Math.random() * 100, 0, 0 );
		U.fireCount.value = i + 1;
		const f = { position: position.clone(), size, intensity, seed: U.fireB.value[ i ].y, follow: null, offset: new Vector3(), life: Infinity, age: 0 };
		if ( smoke ) f.smoke = this.addSmoke( position.clone().add( new Vector3( 0, size * 1.2, 0 ) ), { radius: size * 0.9, height: smokeHeight, darkness: 0.85, density: 0.7 } );
		if ( this.lights ) {

			f.light = this.lights.add( {
				position: position.clone().add( new Vector3( 0, size * 0.8, 0 ) ), color: new Color( 1.0, 0.5, 0.18 ),
				intensity: 14 * size * intensity, range: 7 + size * 5, kind: 'fire', flicker: 0.18, always: true,
			} );

		}

		this.fires.push( f );
		return f;

	}

	// attach to a moving object (with an offset from its position) and / or give a lifetime
	attach( handle, follow, offset = new Vector3(), life = Infinity ) {

		if ( ! handle ) return handle;
		handle.follow = follow;
		handle.offset.copy( offset );
		handle.life = life;
		if ( handle.smoke ) this.attach( handle.smoke, follow, offset.clone().add( new Vector3( 0, handle.size * 1.2, 0 ) ), life );
		return handle;

	}

	remove( h ) {

		if ( ! h ) return;
		h.dead = true;
		if ( h.smoke ) h.smoke.dead = true;
		if ( h.light ) h.light.enabled = false;

	}

	update( windDir, windSpeed, dt = 0 ) {

		const w = this.U.wind.value;
		w.set( windDir.x * windSpeed * 0.12, windDir.y * windSpeed * 0.12 );
		const U = this.U;
		for ( const list of [ this.fires, this.smokes ] ) {

			for ( let i = list.length - 1; i >= 0; i -- ) {

				const h = list[ i ];
				h.age += dt;
				if ( h.age > h.life ) h.dead = true;
				if ( h.dead ) {

					if ( h.light ) h.light.enabled = false;
					list.splice( i, 1 );
					continue;

				}

				if ( h.follow ) h.position.copy( h.follow.position ).add( h.offset );

			}

		}

		// repack (fading out over the last fifth of a lifetime)
		const fade = ( h ) => Number.isFinite( h.life ) ? Math.min( 1, ( h.life - h.age ) / ( h.life * 0.2 ) ) : 1;
		this.fires.forEach( ( f, i ) => {

			U.fireA.value[ i ].set( f.position.x, f.position.y, f.position.z, f.size );
			U.fireB.value[ i ].set( f.intensity * fade( f ), f.seed, f.age, 0 );
			if ( f.light ) {

				f.light.scale = fade( f );
				f.light.position.copy( f.position );
				f.light.position.y += f.size * 0.8;

			}

		} );
		this.smokes.forEach( ( s, i ) => {

			U.smokeA.value[ i ].set( s.position.x, s.position.y, s.position.z, s.radius );
			U.smokeB.value[ i ].set( s.height, s.darkness, s.density * fade( s ), s.seed );
			U.smokeAge.value[ i ].x = s.age;

		} );
		U.fireCount.value = this.fires.length;
		U.smokeCount.value = this.smokes.length;

	}

}
