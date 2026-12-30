import { Material } from '../engine/render/Material.js';
import { Mesh } from '../engine/scene/Mesh.js';
import { PlaneGeometry } from '../engine/geometry/index.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { StorageBuffer } from '../engine/gpu/Texture.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { shadowModule } from '../engine/render/wgsl/lighting.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';
import { thermalModule } from '../thermal/Thermal.js';

// Explosions and their aftermath (ported from reaper-ir-strike.html's particle model): smoke puffs,
// fireballs, the flash, and fragments flying out (streaks, some trailing smoke, some starting small fires where
// they land; tumbling sheets of metal and roofing; clods of soil). A CPU simulation (drag toward the wind,
// buoyancy, the ground and the buildings: `heights`, a HeightField); every frame the live particles and the flying
// sheets are sorted back to front and uploaded to a storage buffer the instanced quads read.
//
// Nothing that lands vanishes: a fragment, a clod, a sheet comes to rest where it falls (on the street or a roof)
// and stays there for minutes, hot ones cooling (in the IR a scatter of hot specks around a strike, as a thermal
// camera sees it); a fast fragment kicks up a spurt of dust where it strikes or skips on; one that meets a wall
// bounces off it. Smoke and dust stop at walls, slide along them and climb them, and settle on roofs.
//
// Each particle carries a temperature T on the original's scale (0.42 = ambient, ~1.9 = flame) and a
// type: 0 smoke / dust, 1 fire, 2 glow (flash, embers), 3 streak (fragment, missile), 4 plate (a sheet in flight),
// 5 a piece lying on the ground. IR: band radiance of ( air + ( T - 0.42 ) x 260 K ). EO: the same T read as a
// flame temperature ( 300 + ( T - 0.42 ) x 1250 K: 1.9 is ~2150 K, white-yellow; 1.2 ~1300 K, orange; under ~0.8 no
// glow), so a fireball goes white, orange, dull red, then soot. Smoke keeps the soot darkness it was born with
// (`dk`, 0 pale dust .. 1 black oil smoke) while it cools; it is lit by the sun on a billowing surface.
//
//   blast.spawn( x, y, z, o )     particle (o: vx vy vz delay life s0 s1 gr T0 T1 cr a0 drag buoy wf type fin rotv dk)
//   blast.frag( x, y, z, vx, vy, vz, o )   fragment (o: kind 0 debris / 1 smoking / 2 tracer / 3 spark / 4 ejecta:
//                                          a clod of soil and rubble trailing dust / 5 plate: a sheet tumbling
//                                          (size sz m, dk), T0 cool drag life mat: what it rests as, DEBRIS)
//   blast.rest( x, y, z, o )      a piece lying there (o: sz half size m, asp, yaw, T0 cool life mat dk)
//   blast.scatter( x, z, R, n, o ) rubble strewn around a point out to R m (denser near it)
//   blast.streak( a, b, T )      a one-frame streak (missiles)
//   blast.update( dt, wind, camera, sun )

export const DEBRIS = { METAL: 0, CONCRETE: 1, SOIL: 2, SHEET: 3, CHAR: 4 };

const MAXP = 7000, MAXF = 2600, MAXS = 32, MAXR = 3000;
const MAX = MAXR + MAXP + MAXF + MAXS;
// the smoke's self-shadow: a grid of GC m cells (GN x GY x GN) around the point the sensor looks at
const GN = 64, GY = 32, GC = 4;
const PK = [ 'x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 's0', 's1', 'gr', 'T0', 'T1', 'cr', 'a0', 'drag', 'buoy', 'wf', 'rot', 'rotv', 'seed', 'type', 'fin', 'dk' ];
const FK = [ 'x', 'y', 'z', 'vx', 'vy', 'vz', 'T0', 'cool', 'drag', 'age', 'life', 'kind', 'tt', 'sz', 'spin', 'ph', 'sd', 'dk', 'mat' ];
const RK = [ 'x', 'y', 'z', 'sz', 'asp', 'yaw', 'T0', 'cool', 'age', 'life', 'mat', 'sd', 'dk' ];
// a resting piece cools to a little over the air temperature (sunlit rubble)
const T_REST = 0.43;
const fr = ( a, b ) => a + ( b - a ) * Math.random();
const ease = ( t ) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * ( 3 - 2 * t );

export class Blast {

	constructor( { depthTexture } ) {

		this.P = {};
		for ( const k of PK ) this.P[ k ] = new Float32Array( MAXP );
		this.F = {};
		for ( const k of FK ) this.F[ k ] = new Float32Array( MAXF );
		this.R = {};
		for ( const k of RK ) this.R[ k ] = new Float32Array( MAXR );
		this.pn = 0;
		this.fn = 0;
		this.rn = 0;
		this.rNext = 0; // full: the next piece to give up its slot
		this.streaks = [];
		this.heights = null; // HeightField: roofs and walls (App sets it once the city is built)
		this.onLand = null; // ( x, z ) => {} a smoking fragment landed (start a small fire)
		this.data = new Float32Array( MAX * 12 );
		// Particles and airborne debris share a depth order (index >= MAXP: fragment).
		this.depth = new Float32Array( MAXP + MAXF );
		this.order = new Int32Array( MAXP + MAXF );
		this.key = new Float32Array( MAXP + MAXF );
		// each particle's current size, temperature, opacity; the sun's and the sky's light reaching it
		this.cs = new Float32Array( MAXP );
		this.cT = new Float32Array( MAXP );
		this.ca = new Float32Array( MAXP );
		this.sunT = new Float32Array( MAXP );
		this.skyT = new Float32Array( MAXP );
		this.grid = new Float32Array( GN * GY * GN );
		this.buffer = new StorageBuffer( { label: 'blast', count: MAX * 3, type: 'vec4f' } );
		this.count = 0;

		const mod = new ShaderModule( { name: 'blast', deps: [ commonModule, thermalModule, shadowModule ], code: /* wgsl */`
fn blViewZ( P: vec3f ) -> f32 { return dot( P - frame.cameraPos, - vec3f( frame.view[ 0 ][ 2 ], frame.view[ 1 ][ 2 ], frame.view[ 2 ][ 2 ] ) ); }
// the LWIR: a few hundred K over the air saturates the picture
fn blKelvin( T: f32 ) -> f32 { return thermal.airK + ( T - 0.42 ) * 260.0; }
// the visible: the same T as a flame temperature
fn blVisK( T: f32 ) -> f32 { return 300.0 + max( T - 0.42, 0.0 ) * 1250.0; }
// incandescence (EO): deep red -> orange -> yellow-white
fn blBlackbody( K: f32 ) -> vec3f {
	let t = sat( ( K - 800.0 ) / 1500.0 );
	let c = vec3f( 1.0, 0.16 + 0.74 * t, 0.02 + 0.6 * t * t );
	return c * pow( sat( ( K - 700.0 ) / 1500.0 ), 2.2 ) * 24.0;
}
// the sun reaching P past the buildings (1 lit)
fn blSun( P: vec3f ) -> f32 {
	var s = 1.0;
#if PASS_MAIN
	s = sunShadowHard( P );
#endif
	return s;
}
` } );

		this.material = new Material( {
			name: 'blast',
			modules: [ commonModule, mod ],
			lit: false,
			transparent: true,
			depthWrite: false,
			side: 'double',
			blending: 'premultiplied',
			velocityWeight: 0,
			textures: { blDepth: depthTexture },
			storage: { blData: this.buffer },
			uniforms: { count: [ 'f32', 0 ] },
			varyings: { vB: 'vec4f', vC: 'vec4f', vUV: 'vec2f', vZ: 'vec2f' },
			vertex: /* wgsl */`
	let i = v.instance;
	let A = blData[ i * 3u ];
	let Bq = blData[ i * 3u + 1u ];
	let C = blData[ i * 3u + 2u ];
	let live = f32( i ) < mat.count;
	let c = v.position.xy;
	let toCam = frame.cameraPos - A.xyz;
	let dist = max( length( toCam ), 0.05 );
	let Vd = toCam / dist;
	var world: vec3f;
	let px = dist * 2.0 / ( frame.proj[ 1 ][ 1 ] * frame.resolution.y );
	let kind = floor( Bq.w );
	if ( kind > 2.5 && kind < 3.5 ) {
		// streak from A to C, at least ~1.3 px wide
		let d = A.xyz - C.xyz;
		let side = normalize( cross( d, Vd ) + vec3f( 1e-5, 0.0, 0.0 ) ) * max( A.w, px * 0.65 );
		world = mix( C.xyz, A.xyz, c.x * 0.5 + 0.5 ) + side * c.y;
	} else if ( kind > 4.5 ) {
		// a piece lying on the ground or a roof: flat, turned by its yaw (B.z), C.x its aspect
		let cy = cos( Bq.z ); let sy = sin( Bq.z );
		world = A.xyz + ( vec3f( cy, 0.0, sy ) * c.x + vec3f( - sy, 0.0, cy ) * ( c.y * C.x ) ) * max( A.w, px * 0.5 );
	} else {
		let right = normalize( cross( vec3f( 0.0, 1.0, 0.0 ), Vd ) + vec3f( 1e-5, 0.0, 0.0 ) );
		let up = cross( Vd, right );
		let cr = cos( Bq.z ); let sr = sin( Bq.z );
		// a plate is foreshortened along its tumble axis (C.x: |cos| of its tumble)
		let cc = select( c, vec2f( c.x, c.y * C.x ), kind > 3.5 );
		let q = vec2f( cc.x * cr - cc.y * sr, cc.x * sr + cc.y * cr );
		world = A.xyz + ( right * q.x + up * q.y ) * max( A.w, px * 0.7 );
	}
	o.vB = Bq;
	o.vC = C;
	o.vUV = c;
	o.vZ = vec2f( blViewZ( A.xyz ), A.w );
	v.useWorld = true;
	v.worldPos = select( vec3f( 0.0, -1e5, 0.0 ), world, live );
	v.worldNormal = Vd;
	v.prevWorldPos = v.worldPos;
`,
			surface: /* wgsl */`
	let uv = in.vs.vUV;
	let T0 = in.vs.vB.x; let a0 = in.vs.vB.y;
	let kind = floor( in.vs.vB.w ); let seed = fract( in.vs.vB.w );
	let isStreak = kind > 2.5 && kind < 3.5;
	let isPlate = kind > 3.5 && kind < 4.5;
	let isRest = kind > 4.5;
	let dk = in.vs.vC.w;
	let r2 = dot( uv, uv );
	// cheap rejections before any noise: outside a puff's disc, hidden behind the scene (soft edge)
	if ( r2 > 1.0 && kind < 2.5 ) { discard; }
	let dS = viewDepth( textureLoad( blDepth, vec2i( in.pixel ), 0 ) );
	let soft = sat( ( dS - blViewZ( in.P ) ) / select( max( in.vs.vZ.y * 0.5, 0.2 ), 0.05, isPlate || isRest ) );
	if ( soft < 0.004 ) { discard; }
	var a: f32; var T: f32;
	var dn = 0.5;
	var edge = 1.0;
	// the camera-facing frame and the puff's own rotation (on screen: R * uv)
	let Vd = normalize( frame.cameraPos - in.P );
	let right = normalize( cross( vec3f( 0.0, 1.0, 0.0 ), Vd ) + vec3f( 1e-5, 0.0, 0.0 ) );
	let up = cross( Vd, right );
	let cr = cos( in.vs.vB.z ); let sr = sin( in.vs.vB.z );
	var Nb = Vd;
	if ( isStreak ) {
		// streak: hot head, cooler tail
		a = a0 * ( 1.0 - abs( uv.y ) ) * mix( 0.2, 1.0, uv.x * 0.5 + 0.5 );
		T = T0 * mix( 0.9, 1.0, uv.x * 0.5 + 0.5 );
	} else if ( isPlate || isRest ) {
		// a sheet (flying, or lying: C.y = 3) is a torn rectangle; a chunk, a stone, a clod an irregular lump
		let e = perlin3( vec3f( uv * 2.3, seed * 11.0 ) ) * 0.22 + perlin3( vec3f( uv * 6.5, seed * 5.0 + 3.0 ) ) * 0.09;
		let sheet = isPlate || abs( in.vs.vC.y - 3.0 ) < 0.5;
		let d = select( sqrt( r2 ) * 0.95, max( abs( uv.x ), abs( uv.y ) * 1.2 ), sheet ) + e;
		a = a0 * smoothstep( 0.8, 0.72, d );
		edge = select( smoothstep( 0.8, 0.35, d ), 1.0, sheet );
		dn = sat( 0.5 + e * 2.2 );
		T = T0;
	} else {
		// The large folds roll with the puff, smaller eddies churn across them.
		let roll = in.vs.vC.z;
		let nu = uv * 0.9 + vec2f( seed * 7.31, seed * 3.17 );
		let phase = seed * 5.0 + roll * 0.48;
		let n = perlin3( vec3f( nu * 1.3, phase ) ) * 0.5 + 0.5;
		let flow = vec2f( n - 0.5, 0.5 - n ) * 0.64;
		let n2 = perlin3( vec3f( ( nu + flow ) * 3.1, seed * 9.0 + roll ) ) * 0.5 + 0.5;
		let n3 = perlin3( vec3f( ( nu + flow * 0.65 ) * 7.0, seed * 3.0 - roll * 1.5 ) ) * 0.5 + 0.5;
		let nn = n * 0.55 + n2 * 0.3 + n3 * 0.15;
		if ( kind < 0.5 ) {
			// turbulent dust: four octaves, the outline eaten away (no round balls), thin wisps between
			// the denser cauliflower lobes; the density varies inside too
			let n4 = perlin3( vec3f( ( nu + flow * 0.3 ) * 15.0, seed * 7.0 - roll * 1.8 ) ) * 0.5 + 0.5;
			let turb = n * 0.45 + n2 * 0.28 + n3 * 0.17 + n4 * 0.1;
			let m = 1.0 - sqrt( r2 );
			let dens = m + ( turb - 0.5 ) * 1.58 - 0.14;
			a = smoothstep( 0.0, 0.45, dens ) * ( 0.28 + 0.72 * smoothstep( 0.32, 0.67, turb ) ) * smoothstep( 0.0, 0.15, m );
			// warm smoke shows its hot cores in the IR (its rim mixed with the air: a hot cloud saturates in
			// ragged lobes, not to the rim of every puff), cool dust is near one temperature
			let core = smoothstep( 0.05, 0.6, m * ( 0.35 + turb * 1.4 ) );
			T = 0.42 + ( T0 - 0.42 ) * mix( 0.12, 1.0, core ) + ( turb - 0.5 ) * ( 0.048 + 0.42 * max( T0 - 0.44, 0.0 ) );
			dn = sat( 0.5 + 2.6 * ( turb - 0.5 ) );
			// the billow's surface (EO only, the IR has no sunlight): the sphere of the puff bent by the slope of
			// its largest billows
			if ( thermal.mode < 0.5 ) {
				let g = ( vec2f( perlin3( vec3f( ( nu + vec2f( 0.08, 0.0 ) ) * 1.3, phase ) ), perlin3( vec3f( ( nu + vec2f( 0.0, 0.08 ) ) * 1.3, phase ) ) ) * 0.5 + 0.5 - n ) / 0.08;
				let rq = vec2f( uv.x * cr - uv.y * sr, uv.x * sr + uv.y * cr );
				let gq = vec2f( g.x * cr - g.y * sr, g.x * sr + g.y * cr );
				let Ns = right * rq.x + up * rq.y + Vd * sqrt( max( 1.0 - r2, 0.0 ) );
				Nb = normalize( Ns - ( right * gq.x + up * gq.y ) * 0.6 );
			}
		} else if ( kind < 1.5 ) {
			let m = 1.0 - sqrt( r2 );
			// Pockets of cool soot break up the hot surface as it mixes with air.
			let fold = m + ( nn - 0.5 ) * 1.85 + ( n3 - 0.5 ) * 0.34;
			a = smoothstep( 0.08, 0.48, fold ) * smoothstep( 0.0, 0.17, m );
			let hot = smoothstep( 0.22, 0.83, fold ) * smoothstep( 0.25, 0.6, nn );
			T = 0.42 + ( T0 - 0.42 ) * ( 0.21 + hot * 1.09 );
		} else {
			// glow: a core falling to nothing at the rim; a big one (the flash) ragged: its radius varies
			// with the noise around it
			let rr = r2 * ( 1.85 - 1.42 * nn );
			let rim = sat( 1.0 - rr );
			a = exp( - rr * 3.0 ) * rim * rim * ( 0.7 + 0.6 * nn );
			T = T0 * ( 0.94 + 0.1 * nn );
		}
		a *= a0;
		if ( r2 > 1.0 ) { a = 0.0; }
	}
	a *= soft;
	if ( a < 0.004 ) { discard; }
	let K = blKelvin( T );
	let Kv = blVisK( T );
	// what a burnt-out flame or a cold fragment is: soot, lit by the sky and the sun
	let ambient = frame.sunColor * 0.12 + frame.skyIrradiance * 0.7;
	var col: vec3f;
	var outA = a;
	if ( thermal.mode > 0.5 ) {
		// The particles traverse the same atmosphere as the scene behind them.
		// Warm soot entrains cooler air. Keep detail in its warm lobes as the
		// flame recedes, with only the incandescent core saturating the feed.
		var apparent = K;
		if ( kind < 0.5 ) {
			let excess = max( 0.0, K - thermal.airK );
			apparent = K - excess + 19.0 * ( 1.0 - exp( -excess / 22.0 ) );
		} else if ( kind < 1.5 ) {
			// As the flame cools its thin edges lose contrast first.
			let heat = sat( ( T - 0.42 ) / 0.92 );
			apparent = mix( thermal.airK, K, heat * heat );
		}
		if ( isPlate ) { apparent = mix( thermal.airK - 10.0, K, 0.42 + 0.3 * dn ); }
		col = vec3f( mix( thB( thermal.airK - 3.0 ), thB( apparent ), thTau( in.P ) ) * a );
	} else if ( kind < 0.5 ) {
		// smoke / dust: grey-brown pulverised concrete and soil, soot-black where it came from a fire or
		// the charge; the sun on its billows (wrapped: light goes into a puff), its dense side in its own shade
		let alb = mix( vec3f( 0.38, 0.305, 0.225 ), vec3f( 0.065, 0.059, 0.054 ), dk ) * ( 0.61 + 0.78 * dn );
		let L = frame.sunDir;
		let ndl = dot( Nb, L );
		let wrapL = sat( ndl * 0.5 + 0.5 );
		let shade = mix( sat( ndl * 0.6 + 0.4 ), wrapL * wrapL, sat( a * 1.3 ) );
		// C.x, C.y: the sun's and the sky's light reaching the puff through the rest of the cloud (a little
		// light always scatters in); low smoke in a building's shadow is in it too
		let sunVis = ( 0.1 + 0.9 * in.vs.vC.x ) * mix( 0.25, 1.0, blSun( in.P ) );
		let lit = frame.sunColor * ( 0.04 + 0.4 * shade ) * sunVis + frame.skyIrradiance * ( 0.45 + 0.4 * Nb.y ) * ( 0.45 + 0.55 * in.vs.vC.y );
		col = ( alb * lit + blBlackbody( Kv ) * 0.35 ) * a;
	} else if ( isPlate ) {
		// a plate: dull metal / roofing, a glint as it turns to the sun (C.y), red-hot if it is
		let alb = vec3f( 0.16, 0.15, 0.14 ) * mix( 1.0, 0.35, dk );
		col = ( alb * ( ambient + frame.sunColor * 0.3 * in.vs.vC.y * in.vs.vC.y ) + blBlackbody( Kv ) ) * a;
	} else if ( isRest ) {
		// a piece lying there (C.y: what it is): lit from above, its rim in its own shade, in the shadow of a
		// building when it lies in one; glowing while it is hot
		let m = in.vs.vC.y;
		var alb = vec3f( 0.1, 0.095, 0.09 );
		if ( m > 0.5 ) { alb = vec3f( 0.43, 0.41, 0.38 ); }
		if ( m > 1.5 ) { alb = vec3f( 0.37, 0.31, 0.24 ); }
		if ( m > 2.5 ) { alb = vec3f( 0.16, 0.15, 0.14 ) * mix( 1.0, 0.35, dk ); }
		if ( m > 3.5 ) { alb = vec3f( 0.035, 0.032, 0.03 ); }
		alb *= 0.65 + 0.7 * dn;
		let lit = frame.sunColor * ( max( frame.sunDir.y, 0.0 ) * 0.32 * blSun( in.P + vec3f( 0.0, 0.05, 0.0 ) ) * mix( 0.35, 1.0, edge ) ) + frame.skyIrradiance * mix( 0.45, 0.8, edge );
		col = ( alb * lit + blBlackbody( Kv ) ) * a;
	} else {
		// fire, glow, hot fragments: emission; a flame is optically thick (it hides what is behind it), the
		// flash and sparks add light; a flame that has cooled is smoke, a cold fragment a dark chip
		let cool = select( 1.0 - sat( ( Kv - 950.0 ) / 500.0 ), 0.0, kind > 1.5 && kind < 2.5 );
		col = ( blBlackbody( Kv ) + vec3f( 0.06, 0.055, 0.05 ) * ambient * cool ) * a;
		outA = a * mix( select( 0.25, 0.65, kind < 1.5 ), 0.8, cool );
	}
	s.albedo = col;
	s.alpha = outA;
`,
			output: 'r.color = vec4f( s.albedo, s.alpha );',
		} );

		const geo = new PlaneGeometry( 2, 2 );
		geo.instanceCount = MAX;
		this.mesh = new Mesh( geo, this.material );
		this.mesh.name = 'blast';
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = 24;
		this.mesh.layers.set( LAYERS.TRANSPARENT );

	}

	// the ground under x, z: a roof, or the street
	groundAt( x, z ) {

		return this.heights ? this.heights.at( x, z ) : 0;

	}

	spawn( x, y, z, o ) {

		if ( this.pn >= MAXP ) return;
		const P = this.P, i = this.pn ++;
		P.x[ i ] = x; P.y[ i ] = y; P.z[ i ] = z;
		P.vx[ i ] = o.vx || 0; P.vy[ i ] = o.vy || 0; P.vz[ i ] = o.vz || 0;
		P.age[ i ] = - ( o.delay || 0 ); P.life[ i ] = o.life || 4;
		P.s0[ i ] = o.s0 ?? 1; P.s1[ i ] = o.s1 ?? 3; P.gr[ i ] = o.gr ?? 1;
		P.T0[ i ] = o.T0 ?? 0.6; P.T1[ i ] = o.T1 ?? 0.42; P.cr[ i ] = o.cr ?? 1; P.a0[ i ] = o.a0 ?? 0.8;
		P.drag[ i ] = o.drag ?? 1; P.buoy[ i ] = o.buoy ?? 0; P.wf[ i ] = o.wf ?? 1;
		P.rot[ i ] = Math.random() * 6.283; P.rotv[ i ] = o.rotv ?? fr( - 0.35, 0.35 );
		P.seed[ i ] = Math.random() * 0.998; P.type[ i ] = o.type || 0; P.fin[ i ] = o.fin ?? 0.05;
		// soot: how dark it stays (by default: as hot as it was born)
		P.dk[ i ] = o.dk ?? Math.min( 1, Math.max( 0, ( P.T0[ i ] - 0.45 ) * 3 ) );

	}

	frag( x, y, z, vx, vy, vz, o ) {

		if ( this.fn >= MAXF ) return;
		const F = this.F, i = this.fn ++;
		F.x[ i ] = x; F.y[ i ] = y; F.z[ i ] = z; F.vx[ i ] = vx; F.vy[ i ] = vy; F.vz[ i ] = vz;
		F.T0[ i ] = o.T0 ?? 1; F.cool[ i ] = o.cool ?? 1; F.drag[ i ] = o.drag ?? 0.3; F.age[ i ] = 0;
		F.life[ i ] = o.life ?? 6; F.kind[ i ] = o.kind || 0; F.tt[ i ] = 0;
		F.sz[ i ] = o.sz ?? 0.5; F.spin[ i ] = o.spin ?? fr( 5, 16 ) * ( Math.random() < 0.5 ? - 1 : 1 ); F.ph[ i ] = Math.random() * 6.283;
		F.sd[ i ] = Math.random() * 0.998; F.dk[ i ] = o.dk ?? 0.5;
		F.mat[ i ] = o.mat ?? DEBRIS.CONCRETE;

	}

	// a piece lying at x, y, z (when every slot is taken, the oldest pieces give theirs up in turn)
	rest( x, y, z, o = {} ) {

		const R = this.R;
		let i;
		if ( this.rn < MAXR ) i = this.rn ++;
		else {

			i = this.rNext;
			this.rNext = ( this.rNext + 1 ) % MAXR;

		}

		R.x[ i ] = x; R.y[ i ] = y; R.z[ i ] = z;
		R.sz[ i ] = o.sz ?? 0.12; R.asp[ i ] = o.asp ?? fr( 0.45, 1 ); R.yaw[ i ] = o.yaw ?? Math.random() * 6.283;
		R.T0[ i ] = o.T0 ?? T_REST; R.cool[ i ] = o.cool ?? 0.05; R.age[ i ] = 0; R.life[ i ] = o.life ?? fr( 420, 720 );
		R.mat[ i ] = o.mat ?? DEBRIS.CONCRETE; R.sd[ i ] = Math.random() * 0.998; R.dk[ i ] = o.dk ?? 0.5;

	}

	// rubble strewn around x, z out to R (most of it near the middle), resting at once
	scatter( x, z, R, n, o = {} ) {

		for ( let k = 0; k < n; k ++ ) {

			const a = Math.random() * 6.283, d = R * ( 0.08 + 0.92 * Math.pow( Math.random(), 1.7 ) );
			const px = x + Math.cos( a ) * d, pz = z + Math.sin( a ) * d;
			const big = Math.random() < 0.12;
			const mat = o.mats ? o.mats[ Math.floor( Math.random() * o.mats.length ) ] : DEBRIS.CONCRETE;
			this.rest( px, this.groundAt( px, pz ), pz, { sz: fr( 0.04, 0.16 ) * ( big ? 2.5 : 1 ) * ( o.scale ?? 1 ), mat, T0: o.T0 ?? T_REST + 0.04, cool: o.cool ?? 0.08, dk: fr( 0.3, 0.9 ) } );

		}

	}

	streak( a, b, T ) {

		if ( this.streaks.length < MAXS ) this.streaks.push( { a: a.clone(), b: b.clone(), T } );

	}

	clear() {

		this.pn = 0;
		this.fn = 0;
		this.rn = 0;
		this.streaks.length = 0;

	}

	killP( i ) {

		this.pn --;
		if ( i !== this.pn ) for ( const k of PK ) this.P[ k ][ i ] = this.P[ k ][ this.pn ];

	}

	killF( i ) {

		this.fn --;
		if ( i !== this.fn ) for ( const k of FK ) this.F[ k ][ i ] = this.F[ k ][ this.fn ];

	}

	killR( i ) {

		this.rn --;
		if ( i !== this.rn ) for ( const k of RK ) this.R[ k ][ i ] = this.R[ k ][ this.rn ];
		if ( this.rNext >= this.rn ) this.rNext = 0;

	}

	update( dt, wind, camera, sun = null ) {

		const P = this.P, F = this.F, R = this.R, H = this.heights;
		// particles: drag toward the wind, buoyancy; the ground, the roofs and the walls
		for ( let i = 0; i < this.pn; i ++ ) {

			// A flash is born in this frame. Even a slow frame must show its peak.
			const firstGlow = P.age[ i ] === 0 && P.type[ i ] === 2;
			const a = P.age[ i ] + ( firstGlow ? Math.min( dt, 1 / 240 ) : dt );
			P.age[ i ] = a;
			if ( a < 0 ) continue;
			if ( a >= P.life[ i ] ) {

				this.killP( i );
				i --;
				continue;

			}

			// Integrate linear drag over just the active part of this frame. A fast
			// expanding skirt should travel the same distance at 20 and 100 fps.
			const step = Math.min( a, dt ), drag = P.drag[ i ];
			const travel = drag > 0 ? - Math.expm1( - drag * step ) / drag : step;
			const wm = P.wf[ i ] * ( 1 + P.y[ i ] * 0.012 );
			const wx = wind.x * wm, wz = wind.z * wm;
			const ox = P.x[ i ], oz = P.z[ i ], oy = P.y[ i ];
			P.x[ i ] += P.vx[ i ] * travel + wx * ( step - travel );
			P.z[ i ] += P.vz[ i ] * travel + wz * ( step - travel );
			P.y[ i ] += P.vy[ i ] * travel + P.buoy[ i ] * ( drag > 0 ? ( step - travel ) / drag : step * step * 0.5 );
			P.vx[ i ] += ( wx - P.vx[ i ] ) * drag * travel;
			P.vz[ i ] += ( wz - P.vz[ i ] ) * drag * travel;
			P.vy[ i ] += ( P.buoy[ i ] - P.vy[ i ] * drag ) * travel;
			let g = 0.4;
			if ( H ) {

				const h = H.at( P.x[ i ], P.z[ i ] );
				if ( h > 0 && P.y[ i ] < h + 0.4 && oy < h + 0.3 && H.at( ox, oz ) < h - 0.3 ) {

					// a wall: the puff stops against it, slides along it (keeping whichever way along it is
					// free) and climbs it
					if ( H.at( P.x[ i ], oz ) < oy - 0.4 ) {

						P.z[ i ] = oz;
						P.vz[ i ] *= - 0.15;

					} else if ( H.at( ox, P.z[ i ] ) < oy - 0.4 ) {

						P.x[ i ] = ox;
						P.vx[ i ] *= - 0.15;

					} else {

						P.x[ i ] = ox;
						P.z[ i ] = oz;
						P.vx[ i ] *= - 0.15;
						P.vz[ i ] *= - 0.15;

					}

					if ( P.vy[ i ] < 1.2 ) P.vy[ i ] = 1.2;
					g = H.at( P.x[ i ], P.z[ i ] ) + 0.4;

				} else g = h + 0.4;

			}

			if ( P.y[ i ] < g ) {

				P.y[ i ] = g;
				if ( P.vy[ i ] < 0 ) P.vy[ i ] = 0;

			}

			P.rot[ i ] += P.rotv[ i ] * step;

		}

		// fragments
		const TRAIL = 0.016, TRAIL4 = 0.55; // s between smoke puffs; m between ejecta dust puffs
		for ( let i = 0; i < this.fn; i ++ ) {

			F.age[ i ] += dt;
			if ( F.age[ i ] > F.life[ i ] ) {

				this.killF( i );
				i --;
				continue;

			}

			const k = F.kind[ i ];
			// a sheet flutters: its drag grows as it turns flat to its path, it drifts with the wind
			const d = Math.max( 0, 1 - F.drag[ i ] * ( k === 5 ? 0.4 + Math.abs( Math.cos( F.ph[ i ] ) ) * 1.6 : 1 ) * dt );
			F.vx[ i ] *= d; F.vz[ i ] *= d; F.vy[ i ] = F.vy[ i ] * d - 9.8 * dt;
			if ( k === 5 ) {

				F.vx[ i ] += wind.x * F.drag[ i ] * 0.5 * dt;
				F.vz[ i ] += wind.z * F.drag[ i ] * 0.5 * dt;
				F.ph[ i ] += F.spin[ i ] * dt;

			}

			const ox = F.x[ i ], oz = F.z[ i ], oy = F.y[ i ];
			F.x[ i ] += F.vx[ i ] * dt; F.y[ i ] += F.vy[ i ] * dt; F.z[ i ] += F.vz[ i ] * dt;
			if ( k === 1 ) {

				F.tt[ i ] -= dt;
				while ( F.tt[ i ] <= 0 ) {

					// a thin, broken trail (the smoke is hot only for a moment)
					F.tt[ i ] += TRAIL * fr( 0.6, 1.8 );
					const b = Math.random();
					this.spawn( F.x[ i ] - F.vx[ i ] * TRAIL * b, F.y[ i ] - F.vy[ i ] * TRAIL * b, F.z[ i ] - F.vz[ i ] * TRAIL * b, { life: fr( 1.5, 3.5 ), s0: 0.22, s1: fr( 0.7, 1.4 ), gr: 0.7, T0: 0.56, T1: fr( 0.42, 0.44 ), cr: 2.5, a0: fr( 0.04, 0.09 ), drag: 1.4, buoy: 0.7, wf: 1, type: 0, fin: 0.03, rotv: fr( - 0.6, 0.6 ), dk: 0.75 } );

				}

			}

			// ejecta: the dust streaming off a clod thrown out of the crater (the "legs" of the blast)
			if ( k === 4 ) {

				// emitted by the distance flown (every TRAIL4 m), so the streamer is continuous at any speed
				const sp = Math.max( 6, Math.hypot( F.vx[ i ], F.vy[ i ], F.vz[ i ] ) );
				F.tt[ i ] -= dt * sp;
				while ( F.tt[ i ] <= 0 ) {

					// Distribute the stream along the entire segment, including long frames.
					const b = - F.tt[ i ] / sp, fade = Math.max( 0.18, 1 - F.age[ i ] * 0.45 );
					F.tt[ i ] += TRAIL4;
					// soil and rubble dust: a little warm from the blast at first, near the air temperature
					this.spawn( F.x[ i ] - F.vx[ i ] * b + fr( - 0.3, 0.3 ), F.y[ i ] - F.vy[ i ] * b + fr( - 0.3, 0.3 ), F.z[ i ] - F.vz[ i ] * b + fr( - 0.3, 0.3 ), { life: fr( 2.5, 5 ), s0: 0.9, s1: fr( 1.8, 3.4 ), gr: 0.7, T0: 0.455, T1: 0.425, cr: 0.8, a0: 0.17 * fade, drag: 1.8, buoy: 0.12, wf: 0.8, type: 0, fin: 0.02, rotv: fr( - 0.5, 0.5 ), dk: 0.12 } );

				}

			}

			const gy = H ? H.at( F.x[ i ], F.z[ i ] ) : 0;
			if ( F.y[ i ] > gy + 0.12 ) continue;
			const T = 0.42 + ( F.T0[ i ] - 0.42 ) * Math.exp( - F.age[ i ] * F.cool[ i ] );
			const spd = Math.hypot( F.vx[ i ], F.vy[ i ], F.vz[ i ] );
			// a wall (it was lower than this roof, and beside it): it bounces off, a chip of dust off the wall
			if ( gy > 0.5 && oy < gy && H.at( ox, oz ) < gy - 0.5 ) {

				F.x[ i ] = ox; F.z[ i ] = oz;
				F.vx[ i ] *= - 0.3; F.vz[ i ] *= - 0.3; F.vy[ i ] *= 0.5;
				if ( spd > 20 && k !== 2 ) this.spawn( ox, oy, oz, { vx: F.vx[ i ] * 0.1, vy: fr( 0.5, 2 ), vz: F.vz[ i ] * 0.1, life: fr( 1.2, 2.5 ), s0: 0.25, s1: fr( 0.8, 1.6 ), gr: 2.5, T0: 0.455, T1: 0.425, cr: 1.2, a0: fr( 0.25, 0.4 ), drag: 2.5, buoy: 0.2, wf: 0.5, type: 0, fin: 0.02, dk: 0.1 } );
				if ( k === 3 ) F.life[ i ] = Math.min( F.life[ i ], F.age[ i ] + 0.1 );
				continue;

			}

			const x = F.x[ i ], z = F.z[ i ];
			if ( k === 0 ) {

				// A small chip settles without kicking up a full chunk's cloud.
				if ( F.sz[ i ] < 0.1 ) {

					this.rest( x, gy, z, { sz: F.sz[ i ], T0: T, cool: 0.6, mat: F.mat[ i ], life: 45 } );
					this.killF( i );
					i --;
					continue;

				}

				// a chunk: skips on when it comes in fast and flat, else stops with a puff of dust and stays
				if ( spd > 30 && - F.vy[ i ] < spd * 0.6 && Math.random() < 0.35 ) {

					F.y[ i ] = gy + 0.15; F.vy[ i ] = Math.abs( F.vy[ i ] ) * 0.28; F.vx[ i ] *= 0.55; F.vz[ i ] *= 0.55;
					this.spawn( x, gy + 0.4, z, { life: fr( 0.8, 1.6 ), s0: 0.3, s1: fr( 0.8, 1.4 ), gr: 2.5, T0: 0.46, T1: 0.42, cr: 1, a0: 0.25, drag: 2.5, buoy: 0.2, wf: 0.5, type: 0, fin: 0.02, dk: 0.1 } );
					continue;

				}

				this.spawn( x, gy + 0.6, z, { life: fr( 1.2, 2.4 ), s0: 0.5, s1: fr( 1.6, 2.6 ), gr: 2.2, T0: 0.47, T1: 0.42, cr: 1, a0: 0.32, drag: 2, buoy: 0.3, wf: 0.6, type: 0, fin: 0.02, dk: 0.15 } );
				this.rest( x, gy, z, { sz: fr( 0.06, 0.22 ), T0: T, cool: fr( 0.03, 0.07 ), mat: F.mat[ i ], dk: F.dk[ i ] } );

			} else if ( k === 1 ) {

				// a burning piece: lands, keeps smoking (sometimes a small fire), charred
				this.spawn( x, gy + 0.8, z, { life: fr( 2.5, 4 ), s0: 1, s1: fr( 3, 5 ), gr: 1.4, T0: 0.55, T1: 0.42, cr: 0.9, a0: 0.6, drag: 1.6, buoy: 0.4, wf: 0.8, type: 0, fin: 0.03 } );
				this.rest( x, gy, z, { sz: fr( 0.12, 0.3 ), T0: Math.max( T, 0.9 ), cool: 0.02, mat: DEBRIS.CHAR, dk: 1 } );
				if ( this.onLand && Math.random() < 0.4 ) this.onLand( x, z );

			} else if ( k === 3 ) {

				// a fragment striking: a spurt of dust (a strike's ring of them), a skip off at a flat angle, or it
				// stays there, hot (a thermal camera sees the scatter of them for a while)
				if ( spd > 25 ) this.spawn( x, gy + 0.25, z, { vx: F.vx[ i ] * 0.02, vy: fr( 2, 6 ), vz: F.vz[ i ] * 0.02, life: fr( 1.5, 3.2 ), s0: 0.2, s1: fr( 0.8, 1.7 ), gr: 2.5, T0: 0.46, T1: 0.425, cr: 1.2, a0: fr( 0.3, 0.55 ), drag: 2.5, buoy: 0.25, wf: 0.5, type: 0, fin: 0.02, dk: 0.12 } );
				if ( spd > 30 && - F.vy[ i ] < spd * 0.35 && Math.random() < 0.45 ) {

					F.y[ i ] = gy + 0.13; F.vy[ i ] = Math.abs( F.vy[ i ] ) * 0.35 + 1.5; F.vx[ i ] *= 0.5; F.vz[ i ] *= 0.5;
					continue;

				}

				if ( Math.random() < 0.45 ) this.rest( x, gy, z, { sz: fr( 0.02, 0.05 ), T0: Math.max( T, 1.0 ), cool: fr( 0.04, 0.1 ), mat: DEBRIS.METAL, dk: 0.6 } );

			} else if ( k === 4 ) {

				// a clod: a burst of dust, the clod and the crumbs it breaks into
				this.spawn( x, gy + 0.5, z, { life: fr( 3, 6 ), s0: 0.8, s1: fr( 2.2, 3.6 ), gr: 1.6, T0: 0.45, T1: 0.42, cr: 0.8, a0: 0.4, drag: 2, buoy: 0.15, wf: 0.6, type: 0, fin: 0.02, dk: 0.1 } );
				const m = F.mat[ i ];
				this.rest( x, gy, z, { sz: fr( 0.12, 0.28 ), T0: T, cool: 0.05, mat: m, dk: 0.5 } );
				for ( let c = 0, n = 1 + Math.floor( Math.random() * 3 ); c < n; c ++ ) {

					const a = Math.random() * 6.283, r = fr( 0.3, 1.5 ), cx = x + Math.cos( a ) * r + F.vx[ i ] * 0.04, cz = z + Math.sin( a ) * r + F.vz[ i ] * 0.04;
					this.rest( cx, this.groundAt( cx, cz ), cz, { sz: fr( 0.04, 0.1 ), T0: T, cool: 0.06, mat: m, dk: 0.5 } );

				}

			} else if ( k === 5 ) {

				// a sheet landing: a slap of dust; it lies flat where it fell
				this.spawn( x, gy + 0.5, z, { life: fr( 1.5, 3 ), s0: F.sz[ i ], s1: F.sz[ i ] * 2.5, gr: 2, T0: 0.45, T1: 0.42, cr: 1, a0: 0.3, drag: 2.5, buoy: 0.2, wf: 0.6, type: 0, fin: 0.02, dk: 0.1 } );
				this.rest( x, gy, z, { sz: F.sz[ i ], asp: fr( 0.55, 0.95 ), T0: T, cool: 0.03, mat: DEBRIS.SHEET, dk: F.dk[ i ] } );

			} else if ( k === 2 ) {

				this.spawn( x, gy + 0.5, z, { life: fr( 0.8, 1.6 ), s0: 0.3, s1: 0.25, gr: 1, T0: 0.9, T1: 0.45, cr: 2, a0: 1, drag: 5, wf: 0, type: 2 } );

			}

			this.killF( i );
			i --;

		}

		// the pieces lying about: gone after their minutes (faded out)
		for ( let i = 0; i < this.rn; i ++ ) {

			R.age[ i ] += dt;
			if ( R.age[ i ] > R.life[ i ] ) {

				this.killR( i );
				i --;

			}

		}

		this.write( camera, sun );

	}

	// The smoke shading itself: every smoke puff's opacity spread over a coarse grid around where the sensor
	// looks; from each puff a march toward the sun (and one straight up, for the sky's light) through it. A
	// cloud gets a dark underside and core and a sunlit top instead of every puff lit as if it were alone.
	selfShadow( camera, sun ) {

		const P = this.P, n = this.pn, g = this.grid, sunT = this.sunT, skyT = this.skyT;
		sunT.fill( 1, 0, n );
		skyT.fill( 1, 0, n );
		if ( ! sun || sun.y < 0.03 ) return;
		const e = camera.matrixWorld.elements, cp = camera.position;
		const fy = - e[ 9 ], t = fy < - 0.05 ? - cp.y / fy : 0;
		const ox = Math.floor( ( cp.x - e[ 8 ] * t ) / GC ) - GN / 2, oz = Math.floor( ( cp.z - e[ 10 ] * t ) / GC ) - GN / 2;
		g.fill( 0 );
		let any = false;
		for ( let i = 0; i < n; i ++ ) {

			const a = this.ca[ i ];
			if ( P.type[ i ] !== 0 || a < 0.03 ) continue;
			const s = this.cs[ i ];
			const cx = Math.floor( P.x[ i ] / GC ) - ox, cy = Math.floor( P.y[ i ] / GC ), cz = Math.floor( P.z[ i ] / GC ) - oz;
			const r = Math.min( 2, Math.floor( s * 0.7 / GC ) ), rr = r * r + 1;
			if ( cx + r < 0 || cx - r >= GN || cz + r < 0 || cz - r >= GN || cy - r >= GY ) continue;
			// extinction per metre: the puff's opacity over its diameter
			const sig = a * 2.2 / ( 2 * Math.max( s, GC * 0.5 ) );
			for ( let dz = - r; dz <= r; dz ++ ) {

				const z = cz + dz;
				if ( z < 0 || z >= GN ) continue;
				for ( let dy = - r; dy <= r; dy ++ ) {

					const y = cy + dy;
					if ( y < 0 || y >= GY ) continue;
					for ( let dx = - r; dx <= r; dx ++ ) {

						const x = cx + dx;
						if ( x < 0 || x >= GN || dx * dx + dy * dy + dz * dz > rr ) continue;
						g[ ( z * GY + y ) * GN + x ] += sig;
						any = true;

					}

				}

			}

		}

		if ( ! any ) return;
		for ( let i = 0; i < n; i ++ ) {

			if ( P.type[ i ] !== 0 || this.ca[ i ] < 0.004 ) continue;
			const x0 = P.x[ i ] / GC - ox, y0 = P.y[ i ] / GC, z0 = P.z[ i ] / GC - oz;
			if ( x0 < 0 || x0 >= GN || z0 < 0 || z0 >= GN || y0 >= GY ) continue;
			let tau = 0, x = x0 + sun.x * 0.5, y = y0 + sun.y * 0.5, z = z0 + sun.z * 0.5;
			for ( let k = 0; k < 16; k ++ ) {

				x += sun.x; y += sun.y; z += sun.z;
				if ( x < 0 || x >= GN || z < 0 || z >= GN || y >= GY ) break;
				if ( y >= 0 ) tau += g[ ( ( z | 0 ) * GY + ( y | 0 ) ) * GN + ( x | 0 ) ] * GC;

			}

			sunT[ i ] = Math.exp( - tau );
			tau = 0;
			for ( let y = Math.max( 0, ( y0 | 0 ) + 1 ); y < GY; y ++ ) tau += g[ ( ( z0 | 0 ) * GY + y ) * GN + ( x0 | 0 ) ] * GC;
			skyT[ i ] = Math.exp( - tau * 0.6 );

		}

	}

	// sort the particles back to front, pack everything for the GPU
	write( camera, sun ) {

		const P = this.P, F = this.F, R = this.R, D = this.data;
		const cp = camera.position;
		const e = camera.matrixWorld.elements;
		const fx = - e[ 8 ], fy = - e[ 9 ], fz = - e[ 10 ];
		const n = this.pn;
		for ( let i = 0; i < n; i ++ ) {

			const age = P.age[ i ], L = P.life[ i ];
			if ( age < 0 ) {

				this.ca[ i ] = 0;
				continue;

			}
			this.cs[ i ] = P.s1[ i ] - ( P.s1[ i ] - P.s0[ i ] ) * Math.exp( - age * P.gr[ i ] );
			this.cT[ i ] = P.T1[ i ] + ( P.T0[ i ] - P.T1[ i ] ) * Math.exp( - age * P.cr[ i ] );
			if ( P.type[ i ] >= 2 ) this.ca[ i ] = P.a0[ i ] * ( 1 - age / L );
			else {

				const fi = Math.min( 1, age / P.fin[ i ] ), u = age / L;
				this.ca[ i ] = P.a0[ i ] * fi * ( u < 0.35 ? 1 : 1 - ease( ( u - 0.35 ) / 0.65 ) );

			}

		}

		this.selfShadow( camera, sun );
		let m = 0;
		for ( let i = 0; i < n; i ++ ) {

			if ( this.ca[ i ] < 0.001 ) continue;
			this.depth[ m ] = ( P.x[ i ] - cp.x ) * fx + ( P.y[ i ] - cp.y ) * fy + ( P.z[ i ] - cp.z ) * fz;
			this.order[ m ++ ] = i;

		}

		// Sparks and debris on the far side of the cloud disappear behind it.
		for ( let i = 0; i < this.fn; i ++ ) {

			this.depth[ m ] = ( F.x[ i ] - cp.x ) * fx + ( F.y[ i ] - cp.y ) * fy + ( F.z[ i ] - cp.z ) * fz;
			this.order[ m ++ ] = MAXP + i;

		}

		const ord = this.order.subarray( 0, m ), depth = this.depth, key = this.key;
		for ( let k = 0; k < m; k ++ ) key[ ord[ k ] ] = depth[ k ];
		ord.sort( ( a, b ) => key[ b ] - key[ a ] );
		let j = 0;
		const put = ( x, y, z, size, T, a, rot, typeSeed, ex, ey, ez, ew = 0 ) => {

			const o = j * 12;
			D[ o ] = x; D[ o + 1 ] = y; D[ o + 2 ] = z; D[ o + 3 ] = size;
			D[ o + 4 ] = T; D[ o + 5 ] = a; D[ o + 6 ] = rot; D[ o + 7 ] = typeSeed;
			D[ o + 8 ] = ex; D[ o + 9 ] = ey; D[ o + 10 ] = ez; D[ o + 11 ] = ew;
			j ++;

		};

		// the pieces on the ground first: everything else is above them (they fade out over their last 20 s)
		for ( let i = 0; i < this.rn; i ++ ) {

			const T = T_REST + ( R.T0[ i ] - T_REST ) * Math.exp( - R.age[ i ] * R.cool[ i ] );
			const a = Math.min( 1, ( R.life[ i ] - R.age[ i ] ) / 20 );
			put( R.x[ i ], R.y[ i ] + 0.03, R.z[ i ], R.sz[ i ], T, a, R.yaw[ i ], 5 + R.sd[ i ], R.asp[ i ], R.mat[ i ], 0, R.dk[ i ] );

		}

		for ( let slot = 0; slot < m; slot ++ ) {

			const index = ord[ slot ];
			if ( index < MAXP ) {

				const i = index;
				const age = P.age[ i ];
				const roll = P.type[ i ] === 1 ? age * 2.3 : P.type[ i ] === 0 ? 0.55 * Math.log1p( age * 1.8 ) : 0;
				put( P.x[ i ], P.y[ i ], P.z[ i ], this.cs[ i ], this.cT[ i ], this.ca[ i ], P.rot[ i ], P.type[ i ] + P.seed[ i ], this.sunT[ i ], this.skyT[ i ], roll, P.dk[ i ] );
				continue;

			}

			const i = index - MAXP, k = F.kind[ i ];
			const T = 0.42 + ( F.T0[ i ] - 0.42 ) * Math.exp( - F.age[ i ] * F.cool[ i ] );
			if ( k === 5 ) {

				// a plate: foreshortened by its tumble, a glint when it faces the sun
				const ph = F.ph[ i ];
				put( F.x[ i ], F.y[ i ], F.z[ i ], F.sz[ i ], T, 1, ph * 0.37 + F.sd[ i ] * 6.283, 4 + F.sd[ i ], Math.max( 0.1, Math.abs( Math.cos( ph ) ) ), Math.max( 0, Math.sin( ph * 1.7 + F.sd[ i ] * 9 ) ), 0, F.dk[ i ] );
				continue;

			}

			const el = Math.min( F.age[ i ], k === 2 ? 0.04 : k === 3 ? 0.012 : 0.016 );
			const ex = F.vx[ i ] * el, ey = F.vy[ i ] * el, ez = F.vz[ i ] * el;
			const a = k === 3 ? Math.max( 0, 1 - F.age[ i ] / F.life[ i ] ) : 1;
			put( F.x[ i ], F.y[ i ], F.z[ i ], 0.06, T, a, 0, 3.5, F.x[ i ] - ex, F.y[ i ] - ey, F.z[ i ] - ez );

		}

		for ( const s of this.streaks ) put( s.a.x, s.a.y, s.a.z, 0.12, s.T, 1, 0, 3.5, s.b.x, s.b.y, s.b.z );
		this.streaks.length = 0;
		this.count = j;
		this.material.uniforms.count.value = j;
		if ( j ) this.buffer.write( D.subarray( 0, j * 12 ) );

	}

}
