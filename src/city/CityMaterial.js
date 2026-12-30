import { Vector4 } from '../engine/math/index.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { standard } from '../materials/Materials.js';
import { thermalModule, thermalOutput } from '../thermal/Thermal.js';

// The city's two materials. Every piece of geometry carries the GeoBuilder attributes
//   tint  (vec3) colour multiplier (paint colour, per-building variation)
//   vdata (vec4) x = surface layer, y = seed, z = grime (asphalt: road half width for the markings,
//                < 0 a zebra crossing), w = war damage (negative half-width on unmarked roads).
//                ROOF uses zw for local terrace dimensions.
//
// cityMaterial: scanned surfaces (CityTextures: one texture-array layer per surface) mapped in world
// space onto the box face the normal points at, at the scan's real size, offset per seed. On top:
// grime (rising damp, rain streaks, dust on ledges), war damage (soot, clusters of bullet pocks with
// the plaster chipped back), road markings, puddles. Layers < 0 are untextured: PAINT (painted metal /
// wood frames), FABRIC (sandbags, tarps).
//
// windowMaterial: glazing with a room behind it (interior mapping: the view ray is traced into a box
// room behind the window, with wallpaper, floor, ceiling, a piece of furniture and curtains), lit by
// the daylight that comes in through the window and, at night, by a lamp in some rooms. vdata: x = seed,
// y = state (WINDOW), z / w = window width / height (m); uv (0, 0) bottom left .. (1, 1) top right.

// layer order = tools/fetch-textures.mjs
export const LAYER = {
	CONCRETE_WALL: 0, BEIGE: 1, CAST: 2, PLASTER: 3, STONE: 4, CRACKED: 5,
	ASPHALT: 6, PAVEMENT: 7, CONCRETE: 8, RUBBLE: 9, RUST: 10, DIRT: 11, REBAR: 12, PAINTED: 13,
	PAINT: - 1, FABRIC: - 2,
	// a whole building as one box: wall texture picked by seed, the window grid drawn by the shader
	FACADE: - 3,
	// vehicles
	GLASS: - 4, RUBBER: - 5, LAMP: - 6,
	// a real (scanned / modelled) vehicle: its colours baked into the vertices (CarModels)
	SCAN: - 7, SOLAR: - 8, ROOF: - 9, LEAVES: - 10,
};

export const WINDOW = { GLASS: 0, BROKEN: 1, BURNT: 2, LIT: 3, DARK: 4 };

// texture repeat relative to the scan's real size (the facades read better a little larger)
const SCALE = [ 2.5, 1, 1, 1.6, 1, 1.6, 1, 1, 1, 1, 1, 1.5, 1, 1 ];

// normal map strength per layer
const NORMAL_STRENGTH = [ 0.9, 0.7, 0.9, 0.8, 1.0, 0.9, 0.9, 1.0, 1.0, 1.2, 1.0, 1.0, 1.1, 0.6 ];

const cityModule = new ShaderModule( {
	name: 'city',
	deps: [ commonModule ],
	code: /* wgsl */`
// box mapping: the axis the normal points along picks the projection; (u, v) in metres with v down
// the wall (image rows), floors / roofs in xz
fn cityProj( p: vec3f, axis: i32, sg: f32 ) -> vec2f {
	if ( axis == 0 ) { return vec2f( - p.z * sg, - p.y ); }
	if ( axis == 1 ) { return vec2f( p.x, p.z * sg ); }
	return vec2f( p.x * sg, - p.y );
}

fn cityAxisTangent( axis: i32, sg: f32 ) -> vec3f {
	if ( axis == 0 ) { return vec3f( 0.0, 0.0, - sg ); }
	if ( axis == 1 ) { return vec3f( 1.0, 0.0, 0.0 ); }
	return vec3f( sg, 0.0, 0.0 );
}

fn cityAAStep( edge: f32, x: f32, w: f32 ) -> f32 { return smoothstep( edge - w, edge + w, x ); }

fn cityNoise( p: vec3f ) -> f32 { return perlin3( p ) * 0.5 + 0.5; }

// set by the surface for the thermal output: 1 where the pixel is glass (far facades' windows)
var<private> cityGlass: f32 = 0.0;
var<private> cityHeat: f32 = 0.0;
// set by the surface: blast scorch heat (0..1, fading with time since the impact)
var<private> cityScorch: f32 = 0.0;

// Moving shadows stay registered to the city across camera and zoom changes.
fn materialSunModulation( P: vec3f, N: vec3f ) -> vec3f {
	let drift = thermal.drift.xz;
	let uv = ( P.xz - drift ) * 0.0012;
	let cover = smoothstep( 0.035, 0.55, perlin2( uv ) + perlin2( uv * 2.6 ) * 0.27 );
	return vec3f( 1.0 - ( 0.09 + 0.55 * thermal.cloud ) * cover * ( 1.0 - frame.night ) );
}

// thermal class of a city layer (Thermal.js thClass)
fn cityThermalClass( L: i32 ) -> i32 {
	if ( cityGlass > 0.5 ) { return 7; }
	if ( L == 6 ) { return 1; }
	if ( L == 11 ) { return 2; }
	if ( L == 9 ) { return 3; }
	if ( L == 10 ) { return 4; }
	if ( L == -1 ) { return 5; }
	if ( L == -2 ) { return 6; }
	if ( L == -4 || L == -6 ) { return 7; }
	if ( L == -7 ) { return 5; }
	if ( L == -5 ) { return 2; }
	if ( L == -8 ) { return 7; }
	if ( L == -10 ) { return 8; }
	return 0;
}
`,
} );

// vehicle: the StorageBuffer of per-vehicle state (vec4: engine, tyres, burning, charred), indexed
// by vdata.y; vdata.z is then the thermal zone (VehicleModels VZ), not grime
export function createCityMaterial( tex, { wire = false, vehicle = null } = {} ) {

	const tiles = [];
	for ( let i = 0; i < 16; i ++ ) {

		const l = tex.layers[ i ];
		const k = SCALE[ i ] ?? 1;
		tiles.push( l ? new Vector4( l.size[ 0 ] * k, l.size[ 1 ] * k, NORMAL_STRENGTH[ i ] ?? 1, 0 ) : new Vector4( 2, 2, 1, 0 ) );

	}

	const m = standard( {
		modules: [ commonModule, cityModule, thermalModule ],
		attributes: { tint: 'vec3f', vdata: 'vec4f' },
		// Hashing a perspective-interpolated float turns tiny rounding errors into stripes.
		varyings: { vTint: 'vec3f', vData: { type: 'vec4f', flat: true } },
		defines: { VEHICLE: vehicle ? 1 : 0, MATERIAL_SUN_MODULATION: 1 },
		storage: vehicle ? { vehState: vehicle } : {},
		output: vehicle ? thermalOutput( 'cityThermalClass( i32( round( in.vs.vData.x ) ) )', /* wgsl */`
		// engine bay, exhaust, tyres, the cab (people, heater); a burning wreck; per vehicle state
		let st = vehState[ u32( round( in.vs.vData.y ) ) ];
		let zone = i32( round( in.vs.vData.z ) );
		if ( zone == 1 ) { Ts += st.x * 26.0; }
		if ( zone == 2 ) { Ts += st.x * 75.0; }
		if ( zone == 3 ) { Ts += st.y * 14.0; }
		if ( zone == 4 ) { Ts += st.x * 3.0; }
		let flick = 0.75 + 0.25 * cityNoise( in.P * 1.7 + vec3f( 0.0, - frame.time * 2.5, 0.0 ) );
		Ts += st.z * 420.0 * flick;
		Ts += st.w * 18.0;
		Ts += cityScorch * 85.0;
` ) : thermalOutput( 'cityThermalClass( i32( round( in.vs.vData.x ) ) )', /* wgsl */`
		let thc = cityThermalClass( i32( round( in.vs.vData.x ) ) );
		// buildings differ: lived in and heated, empty, burnt out (per seed)
		if ( thc == 0 ) {
			let roof = smoothstep( 0.6, 0.97, s.normal.y );
			let mass = hash11( in.vs.vData.y * 7.13 );
			Ts += ( mass - 0.45 ) * ( 2.6 + roof * 2.1 );
			Ts += roof * ( cityNoise( in.P * 0.108 ) - 0.5 ) * ( 2.4 + thermal.sunNow * 2.0 );
		}
		Ts += cityHeat;
		// asphalt gives back the day's heat through the night
		if ( thc == 1 ) {
			let pavement = cityNoise( in.P * 0.07 );
			Ts += ( 2.5 + 2.0 * pavement ) * ( 1.0 - thermal.sunNow ) + ( pavement - 0.5 ) * 1.9;
		}
		// fine variation within a surface (patches of damp, repairs, stains)
		Ts += ( cityNoise( in.P * 0.35 ) - 0.5 ) * 1.2;
		Ts += cityScorch * 85.0;
` ),
		uniforms: {
			tiles: [ 'vec4f[16]', tiles ],
			wetness: [ 'f32', 0.35 ], // puddle coverage on the roads (0 dry .. 1 after heavy rain)
			debug: [ 'f32', 0 ], // 1: plain tint (pipeline checks)
			// blast craters: x, z, radius (m, 0 = none), time of the impact (frame.time)
			craters: [ 'vec4f[16]', Array.from( { length: 16 }, () => new Vector4( 0, 0, 0, 0 ) ) ],
		},
		textures: { cityAlbedo: tex.albedo, cityNormal: tex.normal, cityARM: tex.arm },
		vertex: '\to.vTint = v.tint;\n\to.vData = v.vdata;\n' + ( wire ? /* wgsl */`
	// cables stay at least ~0.6 px wide: thinner, they break up and flicker (vdata.z = radius)
	let px = distance( v.position, frame.cameraPos ) * 2.0 / ( frame.proj[ 1 ][ 1 ] * frame.resolution.y );
	v.position += v.normal * clamp( px * 0.6 - v.vdata.z, 0.0, v.vdata.z * 3.0 );
` : '' ),
	} );
	m.name = wire ? 'wire' : 'city';
	m.surface = /* wgsl */`
	let L = i32( round( in.vs.vData.x ) );
	let seed = in.vs.vData.y;
#if VEHICLE
	let grime = 0.3;
#else
	let grime = select( in.vs.vData.z, 0.45, L == -9 );
#endif
	let damage = select( in.vs.vData.w, 0.0, L == -9 );
	let ribbon = L == 6 && damage < 0.0;
	let tint = select( in.vs.vTint, in.vs.vTint.ggg, ribbon );
	let P = in.P;
	let N0 = normalize( s.normal );
	// derivatives first (uniform control flow)
	let dPx = dpdx( P ); let dPy = dpdy( P );
	let uvW = fwidth( in.uv );
	let An = abs( N0 );
	var axis = 2;
	if ( An.x >= An.y && An.x >= An.z ) { axis = 0; } else if ( An.y >= An.z ) { axis = 1; }
	let nAxis = select( select( N0.z, N0.y, axis == 1 ), N0.x, axis == 0 );
	let sg = select( -1.0, 1.0, nAxis >= 0.0 );
	let uvM = cityProj( P, axis, sg );
	var T = cityAxisTangent( axis, sg );
	T = normalize( T - N0 * dot( N0, T ) );
	let B = cross( N0, T );
	let vert = 1.0 - smoothstep( 0.4, 0.7, An.y );
	// size of a pixel in the bullet-pock grid (6 cells per metre)
	let pockPx = length( fwidth( uvM ) ) * 6.0;

	var alb = tint;
	var rough = 0.6;
	var metal = 0.0;
	var ao = 1.0;
	var nrm = N0;
	// far facade: one of the wall scans (roofs: concrete)
	let wallSet = array<i32, 5>( 2, 1, 3, 0, 5 );
	let Lt = select( select( L, 8, L == -9 ), select( 8, wallSet[ u32( hash11( seed * 3.7 ) * 4.99 ) ], vert > 0.5 ), L == -3 );
	if ( Lt >= 0 ) {
		let tile = mat.tiles[ Lt ];
		let off = vec2f( hash11( seed * 1.31 + 0.17 ), hash11( seed * 2.77 + 0.61 ) ) * 17.0;
		let uv = uvM / tile.xy + off;
		let gx = cityProj( dPx, axis, sg ) / tile.xy;
		let gy = cityProj( dPy, axis, sg ) / tile.xy;
		let a = textureSampleGrad( cityAlbedo, smpAnisoRepeat, uv, Lt, gx, gy );
		let n = textureSampleGrad( cityNormal, smpAnisoRepeat, uv, Lt, gx, gy );
		let r = textureSampleGrad( cityARM, smpAnisoRepeat, uv, Lt, gx, gy );
		var tn = n.xyz * 2.0 - 1.0;
		// the mip-averaged normal is shorter where the bumps vary inside the pixel: rougher there
		let nLen = length( tn );
		tn = vec3f( tn.xy * tile.z, max( tn.z, 0.05 ) );
		nrm = normalize( T * tn.x + B * tn.y + N0 * tn.z );
		alb = a.rgb * tint;
		ao = r.r; rough = max( r.g, sat( ( 1.0 - nLen ) * 4.0 ) ); metal = r.b;
	} else if ( L == -10 ) {
		// Cool, shaded foliage with small highlights between the outer leaves.
		let leaf = cityNoise( P * 8.0 + seed );
		let clusters = cityNoise( P * 2.3 + seed );
		let light = smoothstep( 0.3, 0.73, leaf * 0.42 + clusters * 0.58 + N0.y * 0.1 );
		alb = tint * ( 0.36 + light * 1.25 );
		rough = 0.87;
		ao = 0.52 + 0.44 * light;
		cityHeat = ( clusters - 0.55 ) * 3.2;
	} else if ( L == -8 ) {
		// Glazed cells on a 1 x 1.8 m module. Filter the grid as it recedes.
		let cells = abs( fract( in.uv * vec2f( 6.0, 5.55556 ) ) - 0.5 );
		let grid = smoothstep( 0.43, 0.5, max( cells.x, cells.y ) ) * ( 1.0 - smoothstep( 0.02, 0.1, length( uvW ) ) );
		alb = mix( tint, vec3f( 0.29, 0.32, 0.34 ), grid * 0.48 );
		rough = 0.24;
		cityHeat = 6.0 * thermal.sunNow - 0.7;
	} else if ( L == -1 ) {
		// paint: slightly uneven, chipped where it is worn down to rusty metal / grey wood
		let n1 = cityNoise( P * 3.1 + seed );
		let chip = smoothstep( 0.8, 0.86, cityNoise( P * 9.0 + seed * 3.0 ) + grime * 0.06 );
		alb = mix( tint * ( 0.9 + 0.12 * n1 ), vec3f( 0.22, 0.13, 0.08 ), chip );
		rough = mix( 0.45 + 0.2 * n1, 0.85, chip );
	} else if ( L == -7 ) {
		// a real vehicle model: its colours (the tint); painted steel
		rough = 0.42;
		metal = 0.15;
	} else if ( L == -4 ) {
		// glass: dark, sharp reflections
		alb = vec3f( 0.015 );
		rough = 0.04;
		cityGlass = 1.0;
	} else if ( L == -5 ) {
		// tyre rubber
		alb = vec3f( 0.032 ) * ( 0.9 + 0.2 * cityNoise( P * 30.0 ) );
		rough = 0.82;
	} else if ( L == -6 ) {
		// lamp lenses
		alb = tint * 0.75;
		rough = 0.12;
		cityGlass = 1.0;
#if !VEHICLE
		let light = smoothstep( 0.06, 0.51, frame.night );
		s.emissive = tint * light * 3.2;
		cityHeat = light * 7.0;
#endif
	} else {
		// fabric: burlap / canvas
		let n1 = cityNoise( P * 23.0 + seed );
		let n2 = cityNoise( P * 4.0 + seed );
		alb = tint * ( 0.8 + 0.2 * n1 ) * ( 0.85 + 0.15 * n2 );
		rough = 0.95;
	}

	// ---- far facade window grid: one window per bay and floor, a plinth band, dark shop fronts
	if ( L == -3 && vert > 0.5 ) {
		let bay = 3.2 + hash11( seed * 5.1 ) * 0.8;
		let fh = 3.25;
		let cu = uvM.x / bay;
		let fy = P.y / fh;
		let fx = fract( cu ) - 0.5;
		let fz = fract( fy );
		let ww = 0.42 - hash11( seed * 9.3 ) * 0.08;
		let px = max( uvW.x, length( dPx ) ) / bay + length( dPy ) / bay;
		let inX = 1.0 - smoothstep( ww * 0.5 - px, ww * 0.5 + px, abs( fx ) );
		let inY = smoothstep( 0.29 - px, 0.29 + px, fz ) * ( 1.0 - smoothstep( 0.76 - px, 0.76 + px, fz ) );
		let shop = select( 0.0, 1.0, P.y < fh && hash11( seed * 2.2 ) > 0.5 );
		let cellId = vec2f( floor( cu ), floor( fy ) ) + seed;
		let residential = select( 1.0, 0.0, fy < 1.0 && ( shop > 0.5 || hash21( cellId * 2.3 ) < 0.24 ) );
		let opening = max( inX * inY * residential, shop * smoothstep( 0.05, 0.12, fz ) * ( 1.0 - smoothstep( 0.82, 0.88, fz ) ) * ( 1.0 - smoothstep( 0.44, 0.47, abs( fx ) ) ) );
		let bar = 1.0 - smoothstep( 0.005, 0.014 + px, min( abs( fx ), abs( fz - 0.62 ) ) );
		let win = opening * ( 1.0 - 0.75 * bar * ( 1.0 - smoothstep( 0.01, 0.065, px ) ) );
		let broken = hash21( cellId ) < damage * 0.6;
		// Each room has a different lamp and evening schedule.
		let lamp = hash21( cellId * 1.7 );
		let lit = !broken && lamp < 0.115 + 0.035 * sin( frame.time * 0.028 + seed * 16.0 );
		let glassCol = select( vec3f( 0.04, 0.045, 0.05 ), vec3f( 0.012 ), broken );
		alb = mix( alb, glassCol, win );
		rough = mix( rough, select( 0.12, 1.0, broken ), win );
		metal = mix( metal, 0.0, win );
		nrm = normalize( mix( nrm, N0, win ) );
		ao = mix( ao, 0.7, win );
		cityGlass = select( 0.0, win, ! broken );
		if ( lit ) {
			let lampColor = mix( vec3f( 1.0, 0.58, 0.25 ), vec3f( 0.62, 0.83, 1.0 ), smoothstep( 0.065, 0.11, lamp ) );
			s.emissive = lampColor * ( 0.23 + shop * 0.18 ) * win * smoothstep( 0.1, 0.7, frame.night );
		}
		// sill line under each window
		let sill = ( 1.0 - smoothstep( ww * 0.5 + 0.02, ww * 0.5 + 0.03, abs( fx ) ) ) * ( 1.0 - smoothstep( 0.0, px * 2.0 + 0.012, abs( fz - 0.27 ) ) ) * residential;
		alb = mix( alb, alb * 1.25 + 0.05, sill );
	}

	// ---- road markings (asphalt: z = road half width, < 0 a zebra crossing; uv = road-local metres:
	// x across from the centre line, y along the road)
	if ( L == 6 && abs( grime ) > 0.0 ) {
		let ru = in.uv.x; let rv = in.uv.y;
		var paint = 0.0;
		if ( grime > 0.0 ) {
			let dash = cityAAStep( 0.5, fract( rv / 6.0 ), uvW.y / 6.0 );
			paint = max( paint, ( 1.0 - cityAAStep( 0.06, abs( ru ), uvW.x ) ) * ( 1.0 - dash ) );
			paint = max( paint, 1.0 - cityAAStep( 0.07, abs( abs( ru ) - ( grime - 0.4 ) ), uvW.x ) );
		} else {
			let stripe = abs( fract( ru / 1.2 ) - 0.5 );
			paint = 1.0 - cityAAStep( 0.25, stripe, uvW.x / 1.2 );
			paint *= 1.0 - cityAAStep( - grime - 0.2, abs( rv ), uvW.y );
		}
		let wear = smoothstep( 0.3, 0.7, cityNoise( vec3f( ru * 1.7, rv * 0.6, seed ) ) * 0.7 + cityNoise( P * 11.0 ) * 0.5 );
		paint *= wear;
		alb = mix( alb, vec3f( 0.6, 0.6, 0.56 ), paint );
		rough = mix( rough, 0.6, paint );
	}

	// ---- per-building tone: no two houses the same shade (paint batches, age, sun side)
	if ( ( L >= 0 && L <= 5 ) || L == -3 || L == 8 ) {
		let tone = hash11( seed * 5.91 + 0.23 );
		let warm = hash11( seed * 2.17 + 0.71 );
		alb *= ( 0.82 + 0.3 * tone ) * mix( vec3f( 0.97, 0.98, 1.03 ), vec3f( 1.04, 1.0, 0.94 ), warm );
	}

	// ---- close-range detail (fades out with the pixel footprint so it costs nothing at distance)
	let footprint = length( fwidth( uvM ) );
	let near = 1.0 - smoothstep( 0.03, 0.12, footprint );
	if ( near > 0.001 && L != 6 && L != -4 && L != -5 && L != -6 && L != -7 && L != -8 && L != -10 ) {
		let top = smoothstep( 0.75, 0.95, N0.y );
		if ( vert > 0.5 ) {
			// walls: patched render (rectangular repairs, a different batch), hairline cracks, paint runs
			let cellU = floor( uvM.x * 0.7 + seed ); let cellV = floor( P.y * 0.9 + seed * 0.3 );
			let patchH = hash11( cellU * 13.7 + cellV * 3.1 + seed );
			let patchEdge = cityNoise( vec3f( uvM.x * 1.4, P.y * 1.8, seed * 2.3 ) );
			let patchM = smoothstep( 0.86, 0.9, patchH ) * smoothstep( 0.35, 0.5, patchEdge ) * grime;
			alb = mix( alb, alb * vec3f( 1.12, 1.08, 1.0 ) * ( 0.85 + 0.3 * hash11( patchH * 91.0 ) ), patchM * near );
			rough = mix( rough, 0.8, patchM * near );
			let crackN = cityNoise( vec3f( uvM.x * 6.0, P.y * 3.0, seed * 4.1 ) );
			let crack = 1.0 - smoothstep( 0.0, 0.02 + footprint * 0.4, abs( crackN - 0.5 ) );
			let crackZone = smoothstep( 0.45, 0.6, cityNoise( vec3f( uvM.x * 0.3, P.y * 0.2, seed * 7.7 ) ) ) * ( 0.4 + 0.6 * grime );
			alb *= 1.0 - crack * crackZone * near * 0.55;
			// dust on sills and ledges: brightened dusty band where the surface faces up a little
			let dustN = cityNoise( vec3f( uvM.x * 2.5, P.y * 2.5, seed ) );
			alb = mix( alb, vec3f( 0.62, 0.57, 0.48 ), smoothstep( 0.35, 0.55, N0.y ) * ( 0.4 + 0.5 * dustN ) * near * 0.6 );
		} else if ( top > 0.5 ) {
			// roofs and ground: tar / bitumen patches, water stains, wind-blown dust drifts, litter
			let tarN = cityNoise( vec3f( P.x * 0.45, seed * 3.3, P.z * 0.45 ) );
			let tar = smoothstep( 0.66, 0.72, tarN ) * select( 0.0, 1.0, L == 8 || L == 0 || L == 2 || L == 5 );
			alb = mix( alb, vec3f( 0.08, 0.075, 0.07 ) * ( 0.8 + 0.5 * cityNoise( P * 2.0 ) ), tar * near * 0.9 );
			rough = mix( rough, 0.55, tar * near );
			let stainN = cityNoise( vec3f( P.x * 0.9, seed * 1.9, P.z * 0.9 ) );
			let stain = smoothstep( 0.58, 0.75, stainN ) * ( 1.0 - tar );
			alb = mix( alb, alb * vec3f( 0.7, 0.68, 0.62 ), stain * near * 0.5 );
			let driftN = cityNoise( vec3f( P.x * 1.6, seed * 0.7, P.z * 0.5 ) );
			let drift = smoothstep( 0.6, 0.85, driftN ) * ( 0.5 + 0.5 * cityNoise( P * 5.0 ) );
			alb = mix( alb, vec3f( 0.6, 0.54, 0.44 ), drift * near * 0.5 * ( 0.5 + grime ) );
			rough = mix( rough, 0.95, drift * near );
			let lit = step( 0.997, hash11( floor( P.x * 3.0 ) * 17.3 + floor( P.z * 3.0 ) * 31.7 + seed ) );
			let litIn = step( 0.5, cityNoise( P * 14.0 ) );
			alb = mix( alb, mix( vec3f( 0.12 ), vec3f( 0.85, 0.82, 0.75 ), hash11( floor( P.x * 3.0 ) + seed ) ), lit * litIn * near * 0.9 );
		}
	}

	// ---- grime: rising damp, rain streaks under ledges, blotches; dust on the tops
	if ( L != 6 && L != 7 && L != 11 && L != -10 ) {
		let blot = cityNoise( vec3f( uvM.x * 0.35, P.y * 0.08, seed ) );
		let streak = cityNoise( vec3f( uvM.x * 5.0, P.y * 0.22, seed * 1.7 ) );
		let damp = 1.0 - smoothstep( 0.0, 0.8 + 0.7 * blot, P.y );
		let g = grime * vert * sat( damp * 0.6 + smoothstep( 0.5, 0.85, streak ) * 0.35 + blot * 0.12 );
		alb = mix( alb, alb * vec3f( 0.62, 0.58, 0.52 ), g );
		rough = mix( rough, 0.95, g * 0.5 );
		if ( vert > 0.5 && ( ( L >= 0 && L <= 5 ) || L == -3 ) ) {
			// Broad variations in porous masonry persist as it cools at dusk.
			let salt = smoothstep( 0.39, 0.7, blot * 0.68 + streak * 0.32 );
			cityHeat += ( 0.48 - salt ) * 1.7 - damp * 1.4;
			alb *= 1.05 - 0.16 * salt;
		}
		let top = smoothstep( 0.75, 0.95, N0.y );
		alb = mix( alb, vec3f( 0.36, 0.34, 0.31 ) * ( 0.8 + 0.4 * blot ), top * grime * 0.45 );
	}

	// ---- war damage: soot and bullet pocks
	if ( damage > 0.001 ) {
		let sn = cityNoise( P * vec3f( 0.22, 0.1, 0.22 ) + seed * 3.1 ) + ( cityNoise( P * 1.4 ) - 0.5 ) * 0.25;
		let soot = smoothstep( 0.78 - damage * 0.4, 0.98, sn ) * damage;
		alb *= mix( 1.0, 0.07, soot );
		rough = mix( rough, 0.92, soot );
		if ( vert > 0.5 ) {
			// pocks come in bursts: clusters where a lower-frequency noise is high
			let cluster = smoothstep( 0.45, 0.75, cityNoise( vec3f( uvM * 0.45, seed * 0.37 ) ) );
			let dens = damage * cluster * 0.55;
			let q = uvM * 6.0;
			let cell = floor( q );
			var best = 9.0; var dir = vec2f( 0.0 ); var size = 0.0;
			for ( var j = -1; j <= 1; j++ ) {
				for ( var i = -1; i <= 1; i++ ) {
					let c = cell + vec2f( f32( i ), f32( j ) );
					if ( hash21( c * 1.37 + seed ) > dens ) { continue; }
					let d = q - ( c + hash22( c + seed * 0.71 ) );
					let dd = length( d );
					if ( dd < best ) { best = dd; dir = d / max( dd, 1e-4 ); size = hash21( c + 17.3 ); }
				}
			}
			let rad = 0.14 + 0.22 * size;
			// anti-aliased edge; far away (a pock smaller than ~2 px) it fades out instead of sparkling
			let w = max( pockPx, 1e-4 );
			let m = ( 1.0 - smoothstep( rad - w, rad + w, best ) ) * sat( 1.6 - pockPx / ( rad * 0.6 ) );
			if ( m > 0.001 ) {
				let t = min( best / rad, 1.0 );
				let chipped = select( vec3f( 0.62, 0.6, 0.56 ), vec3f( 0.7, 0.64, 0.54 ), L == 1 || L == 4 );
				alb = mix( alb, chipped, 0.75 * ( 1.0 - t * t ) * m );
				alb *= mix( 1.0, mix( 0.3, 1.0, smoothstep( 0.15, 0.45, t ) ), m );
				// the crater wall tilts toward its centre (u along T, v down: -B)
				nrm = normalize( nrm - ( T * dir.x - B * dir.y ) * 0.9 * ( 1.0 - t ) * m );
				ao *= mix( 1.0, mix( 0.35, 1.0, t ), m );
				rough = mix( rough, 0.95, ( 1.0 - t ) * m );
			}
		}
	}

	// Terrace measurements are carried by the top face only, in local metres.
	if ( L == -9 ) {
		let edge = min( in.uv, in.vs.vData.zw - in.uv );
		let d = min( edge.x, edge.y ) - 0.2;
		let weather = cityNoise( P * 0.38 + seed );
		let skirting = 1.0 - smoothstep( 0.0, 0.25 + weather * 0.75, d );
		let batch = hash11( seed * 2.83 );
		let membrane = 1.0 - smoothstep( 0.22, 0.32, batch );
		let tiles = in.uv / mix( vec2f( 2.5, 3.5 ), vec2f( 1.05, 5.0 ), membrane );
		let seamDist = abs( fract( tiles + 0.5 ) - 0.5 );
		let joint = 1.0 - smoothstep( 0.0, 0.016 + footprint * 0.24, min( seamDist.x, seamDist.y ) );
		let panel = hash21( floor( tiles ) + seed );
		let stain = smoothstep( 0.49, 0.7, weather + skirting * 0.09 );
		alb *= mix( vec3f( 0.51, 0.53, 0.55 ), vec3f( 1.35, 1.28, 1.16 ), batch );
		alb *= ( 0.9 + 0.2 * panel ) * ( 1.0 - stain * 0.35 - joint * near * 0.45 );
		alb *= 1.0 - 0.52 * skirting;
		ao *= 1.0 - 0.6 * skirting;
		cityHeat = membrane * ( 1.5 + 2.0 * thermal.sunNow ) - stain * 1.6 + panel * 0.65 + skirting * ( 1.1 - 3.5 * thermal.sunNow );
	}

	// The OSM ribbons carry negative half-width in w. Keep wear in road coordinates,
	// with dust and broken edges fixed in world space through bends.
	var roadDust = 0.0;
	if ( ribbon ) {
		let continuity = smoothstep( 0.24, 0.94, in.vs.vTint.r );
		let hw = -damage;
		let grit = cityNoise( P * 1.6 );
		let drift = cityNoise( P * 0.29 + seed );
		let across = abs( in.uv.x );
		let edge = hw - across + 0.65 * ( grit - 0.5 );
		roadDust = continuity * ( 1.0 - smoothstep( -0.12, 0.24 + 1.25 * drift, edge ) );
		let lane = hw / max( 1.0, round( hw / 3.5 ) );
		let offset = fract( across / lane ) * lane - lane * 0.5;
		let wheel = abs( abs( offset + drift * 0.48 - 0.24 ) - min( 0.8, lane * 0.27 ) );
		let worn = continuity * ( 1.0 - smoothstep( 0.03, 0.44, wheel ) ) * ( 0.29 + grit * 0.69 );
		let q = in.uv / vec2f( 1.6, 3.2 ) + seed + ( grit - 0.5 ) * 0.12;
		let bounds = abs( fract( q ) - 0.5 );
		let repair = step( 0.958, hash21( floor( q ) ) ) * ( 1.0 - smoothstep( 0.38, 0.44, max( bounds.x, bounds.y ) ) );
		let cracks = ( 1.0 - smoothstep( 0.0, 0.038, abs( grit - 0.5 ) ) ) * smoothstep( 0.52, 0.68, drift );
		alb *= ( 0.49 + drift * 0.38 ) * ( 1.0 - worn * 0.27 - repair * 0.45 - cracks * near * 0.54 );
		alb = mix( alb, vec3f( 0.29, 0.218, 0.145 ) * ( 0.65 + grit * 0.65 ), roadDust * 0.78 );
		rough = mix( rough - 0.11 * worn, 0.96, roadDust );
		cityHeat = repair * 1.35 + worn * 0.7 - 2.8 * roadDust;
	}
	if ( L == 11 && P.y < 0.01 ) {
		let soil = cityNoise( vec3f( P.x * 0.072, 5.3, P.z * 0.116 ) );
		let gravel = cityNoise( P * 0.82 + 14.4 );
		let packed = smoothstep( 0.36, 0.65, soil + gravel * 0.32 - 0.16 );
		alb *= mix( vec3f( 0.71, 0.73, 0.75 ), vec3f( 1.1, 1.05, 1.0 ), packed ) * ( 0.8 + gravel * 0.4 );
		let clumps = cityNoise( P * 0.29 + 7.1 );
		let scrub = smoothstep( 0.62, 0.8, clumps + ( gravel - 0.5 ) * 0.6 - packed * 0.22 );
		alb *= mix( vec3f( 1.0 ), vec3f( 0.46, 0.55, 0.28 ), scrub );
		cityHeat = ( 0.5 - packed ) * 0.74 - scrub * 1.4;
	}

	// ---- puddles on the roads
	if ( L == 6 && N0.y > 0.9 ) {
		let pn = perlin3( vec3f( P.x * 0.08, 0.0, P.z * 0.08 ) + seed ) * 0.65 + perlin3( vec3f( P.x * 0.33, 1.0, P.z * 0.33 ) ) * 0.35;
		let wet = mat.wetness * ( 1.0 - roadDust ) * smoothstep( 0.42 - mat.wetness * 0.3, 0.46 - mat.wetness * 0.3, pn );
		let damp = sqrt( mat.wetness ) * ( 1.0 - roadDust ) * smoothstep( 0.3 - mat.wetness * 0.3, 0.46 - mat.wetness * 0.3, pn );
		cityHeat -= damp * 2.0;
		alb *= mix( 1.0, 0.55, damp ) * mix( 1.0, 0.7, wet );
		rough = mix( mix( rough, rough * 0.6, damp ), 0.03, wet );
		nrm = normalize( mix( nrm, N0, wet ) );
		ao = mix( ao, 1.0, wet );
	}

#if VEHICLE
	{
		let st = vehState[ u32( round( seed ) ) ];
		let charK = sat( st.w );
		if ( L == -6 ) { s.emissive = tint * frame.night * smoothstep( 0.45, 0.85, st.x ) * ( 1.0 - charK ); }
		// burnt-out steel: paint burnt off to pale ash grey, rust blooming orange-brown, black soot
		// low down and around the openings
		let n1 = cityNoise( P * 2.1 + seed );
		let n2 = cityNoise( P * 7.3 - seed );
		let ash = vec3f( 0.3, 0.29, 0.27 ) * ( 0.75 + 0.45 * n2 );
		let rust = vec3f( 0.3, 0.14, 0.06 ) * ( 0.7 + 0.5 * n2 );
		var burnt = mix( ash, rust, smoothstep( 0.45, 0.75, n1 ) );
		burnt = mix( burnt, vec3f( 0.03, 0.028, 0.025 ), sat( smoothstep( 1.1, 0.3, P.y ) * 0.7 + smoothstep( 0.6, 0.85, n2 ) * 0.5 ) );
		alb = mix( alb, burnt, charK );
		rough = mix( rough, 0.9, charK );
		metal = mix( metal, 0.0, charK );
		if ( charK > 0.5 ) { cityGlass = 0.0; }
	}
#endif
	// ---- blast craters: soot spread over the ground and the walls around, a pit, residual heat
	for ( var k = 0; k < 16; k++ ) {
		let c = mat.craters[ k ];
		if ( c.z <= 0.0 ) { continue; }
		let r = c.z;
		let d = length( vec3f( P.x - c.x, max( P.y, 0.0 ) * 0.7, P.z - c.y ) ) + ( cityNoise( P * 0.8 + f32( k ) * 3.1 ) - 0.5 ) * r * 0.7;
		let sc = smoothstep( r * 2.4, r * 0.35, d );
		let pit = smoothstep( r * 0.95, r * 0.25, d ) * ( 1.0 - smoothstep( 0.2, 0.6, P.y ) );
		alb *= mix( 1.0, 0.13, sc ) * mix( 1.0, 0.55, pit );
		rough = mix( rough, 0.96, sc );
		nrm = normalize( mix( nrm, N0, sc * 0.5 ) );
		let age = max( frame.time - c.w, 0.0 );
		cityScorch = max( cityScorch, sc * exp( - age / 70.0 ) + pit * exp( - age / 220.0 ) * 0.5 );
	}

	if ( mat.debug > 0.5 ) { alb = tint * 0.6; rough = 0.8; metal = 0.0; ao = 1.0; nrm = N0; }
	if ( mat.debug > 1.5 ) { alb = vec3f( 0.5 ); }
	s.albedo = alb;
	s.roughness = clamp( rough, 0.03, 1.0 );
	s.metalness = metal;
	s.ao = ao;
	s.normal = nrm;
`;
	return m;

}

export function createWindowMaterial() {

	const m = standard( {
		modules: [ commonModule, cityModule, thermalModule ],
		// IR: glass is opaque in the LWIR (its own temperature plus the cold sky it reflects); broken
		// panes show the room, a little warmer than the night air, warmer where people are
		output: /* wgsl */`
	if ( thermal.mode > 0.5 ) {
		let state = i32( round( in.vs.vData.y ) );
		var Tin = thermal.airK + 2.5;
		if ( state == ${ WINDOW.LIT } ) { Tin += 4.0; }
		if ( state == ${ WINDOW.BURNT } ) { Tin = thermal.airK + 0.5; }
		let tau = thTau( in.P );
		let Lin = thB( Tin ) * tau + thB( thermal.airK - 3.0 ) * ( 1.0 - tau );
		let Tg = mix( thermal.airK, Tin, 0.45 );
		let Lg = thApparent( in.P, s.normal, Tg, thClass( 7 ).x );
		let L = mix( Lin, Lg, s.specularIntensity );
		r.color = vec4f( L, L, L, 1.0 );
	}
`,
		attributes: { tint: 'vec3f', vdata: 'vec4f' },
		varyings: { vTint: 'vec3f', vData: { type: 'vec4f', flat: true } },
		vertex: '\to.vTint = v.tint;\n\to.vData = v.vdata;\n',
	} );
	m.name = 'window';
	m.surface = /* wgsl */`
	let seed = in.vs.vData.x;
	let state = i32( round( in.vs.vData.y ) );
	let ww = in.vs.vData.z;
	let wh = in.vs.vData.w;
	let N = normalize( s.normal );
	let uvW = fwidth( in.uv );
	let Tw = normalize( cross( vec3f( 0.0, 1.0, 0.0 ), N ) );
	let Vd = normalize( in.P - frame.cameraPos );
	// the room: x along the facade, y up, z into the building; origin at the window centre
	var d = vec3f( dot( Vd, Tw ), Vd.y, - dot( Vd, N ) );
	d = vec3f( select( d.x, 1e-5, abs( d.x ) < 1e-5 ), select( d.y, 1e-5, abs( d.y ) < 1e-5 ), max( d.z, 1e-4 ) );
	let o = vec3f( ( in.uv.x - 0.5 ) * ww, ( in.uv.y - 0.5 ) * wh, 0.0 );
	let h1 = hash11( seed * 3.17 + 0.5 );
	let h2 = hash11( seed * 5.31 + 1.7 );
	let h3 = hash11( seed * 7.13 + 2.9 );
	let halfW = max( ww * 0.5 + 0.8, 1.5 ) + h1 * 1.2;
	let xOff = ( h2 - 0.5 ) * 0.8;
	let fl = - ( 0.9 + wh * 0.5 );
	let ce = fl + 2.9;
	let depth = 3.2 + h3 * 2.5;
	let tx = ( select( - halfW, halfW, d.x > 0.0 ) + xOff - o.x ) / d.x;
	let ty = ( select( fl, ce, d.y > 0.0 ) - o.y ) / d.y;
	let tz = depth / d.z;
	let t = min( tx, min( ty, tz ) );
	let hp = o + d * t;

	// wallpaper palette, faded
	let pal = array<vec3f, 6>( vec3f( 0.62, 0.55, 0.42 ), vec3f( 0.45, 0.52, 0.42 ), vec3f( 0.42, 0.5, 0.58 ),
		vec3f( 0.6, 0.45, 0.42 ), vec3f( 0.55, 0.55, 0.52 ), vec3f( 0.5, 0.42, 0.32 ) );
	let wall = pal[ u32( h1 * 5.99 ) ] * select( 1.0, 0.9 + 0.1 * step( 0.5, fract( hp.x * 4.0 + hp.z * 4.0 ) ), h2 > 0.5 );
	var col: vec3f;
	var edge: f32;
	if ( t == tz ) {
		col = wall * 0.9;
		edge = min( min( hp.x + halfW - xOff, halfW + xOff - hp.x ), min( hp.y - fl, ce - hp.y ) );
	} else if ( t == tx ) {
		col = wall;
		edge = min( min( hp.y - fl, ce - hp.y ), depth - hp.z );
	} else if ( d.y < 0.0 ) {
		// floor boards
		let plank = 0.85 + 0.15 * hash11( floor( hp.x * 5.0 ) + seed );
		col = vec3f( 0.2, 0.13, 0.08 ) * plank;
		edge = min( min( hp.x + halfW - xOff, halfW + xOff - hp.x ), depth - hp.z );
	} else {
		col = vec3f( 0.7, 0.68, 0.64 );
		edge = min( min( hp.x + halfW - xOff, halfW + xOff - hp.x ), depth - hp.z );
	}
	var ao = 0.5 + 0.5 * smoothstep( 0.0, 0.7, edge );

	// a wardrobe / sofa against the back wall
	{
		let fw = 0.9 + h2 * 1.2;
		let fx = ( h3 - 0.5 ) * ( 2.0 * halfW - fw ) + xOff;
		let fh = select( 0.85, 1.9, h1 > 0.6 );
		let bmin = vec3f( fx - fw * 0.5, fl, depth - 0.6 );
		let bmax = vec3f( fx + fw * 0.5, fl + fh, depth );
		let t0 = ( bmin - o ) / d; let t1 = ( bmax - o ) / d;
		let tn = max( max( min( t0.x, t1.x ), min( t0.y, t1.y ) ), min( t0.z, t1.z ) );
		let tf = min( min( max( t0.x, t1.x ), max( t0.y, t1.y ) ), max( t0.z, t1.z ) );
		if ( tn < tf && tn > 0.0 && tn < t ) {
			col = select( vec3f( 0.16, 0.1, 0.06 ), vec3f( 0.25, 0.2, 0.17 ), h1 > 0.6 ) * ( 0.8 + 0.2 * h3 );
			ao = 0.75;
		}
	}

	// daylight through the window, falling off into the room; lamps in some rooms at night
	let day = frame.skyIrradiance * 0.55 + frame.sunColor * 0.012;
	var light = day * ( 1.0 / ( 1.0 + hp.z * 0.45 ) ) * ao;
	if ( state == ${ WINDOW.LIT } ) {
		light += vec3f( 1.0, 0.62, 0.32 ) * 0.5 * smoothstep( 0.1, 0.7, frame.night ) * ao;
	}
	var radiance = col * light;

	// curtains a little behind the glass
	if ( state == ${ WINDOW.GLASS } || state == ${ WINDOW.LIT } ) {
		let cx = o.x + d.x * ( 0.12 / d.z );
		let cw = ww * ( 0.15 + 0.3 * h3 );
		if ( h2 > 0.35 && ( cx < - ww * 0.5 + cw || cx > ww * 0.5 - cw ) ) {
			let fold = 0.8 + 0.2 * sin( cx * 40.0 );
			radiance = in.vs.vTint * fold * ( frame.skyIrradiance * 0.8 + frame.sunColor * 0.02 );
			if ( state == ${ WINDOW.LIT } ) { radiance += in.vs.vTint * vec3f( 1.0, 0.62, 0.32 ) * 0.35 * frame.night; }
		}
	}
	if ( state == ${ WINDOW.BURNT } ) { radiance = vec3f( 0.012, 0.01, 0.009 ) * ( 0.5 + ao ); }
	if ( state == ${ WINDOW.DARK } ) { radiance *= 0.25; }

	// glass: missing in broken / burnt windows except for shards along the frame
	let e = min( min( in.uv.x, 1.0 - in.uv.x ) * ww, min( in.uv.y, 1.0 - in.uv.y ) * wh );
	var glass = 1.0;
	if ( state == ${ WINDOW.BROKEN } || state == ${ WINDOW.BURNT } ) {
		let jag = perlin2( in.uv * vec2f( 6.0, 8.0 ) + seed * 3.3 ) * 0.12 + perlin2( in.uv * 23.0 + seed ) * 0.04;
		let ew = max( uvW.x * ww, uvW.y * wh );
		glass = 1.0 - smoothstep( 0.07 + jag - ew, 0.07 + jag + ew, e );
	}
	let dirt = cityNoise( vec3f( in.uv * vec2f( ww, wh ) * 1.5, seed ) );
	s.albedo = vec3f( 0.02 ) * glass;
	s.metalness = 0.0;
	s.roughness = mix( 1.0, 0.04 + dirt * 0.12, glass );
	s.specularIntensity = glass;
	s.emissive = radiance * mix( 1.0, 0.85, glass );
	s.normal = N;
`;
	return m;

}
