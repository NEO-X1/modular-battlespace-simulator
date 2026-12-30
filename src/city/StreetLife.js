import { Builder, Part } from './GeoBuilder.js';
import { LAYER } from './CityMaterial.js';
import { mulberry32 } from '../util/Noise.js';
import { PAINT, VEHICLE_KINDS } from '../world/VehicleModels.js';

// Reuse the civilian bodies, wheels and glazing. Parked scenery is baked into
// its block and doesn't take a moving vehicle's slot in the simulation.
const parked = new Map();
function park( B, rand, x, y, z, yaw, sedanOnly = false ) {

	const choice = rand();
	const kind = sedanOnly || choice < 0.66 ? 'sedan' : choice < 0.86 ? 'van' : 'pickup';
	const paint = Math.floor( rand() * PAINT[ kind ].length );
	const key = kind + paint;
	if ( ! parked.has( key ) ) {

		const model = new Builder();
		VEHICLE_KINDS[ kind ].build( model, paint, { tint: PAINT[ kind ][ paint ] } );
		const batch = model.batches.veh;
		// The city material expects weathering in place of the engine heat zone.
		for ( let i = 2; i < batch.data.length; i += 4 ) batch.data[ i ] = 0.32;
		parked.set( key, batch );

	}
	B.pushAt( x, y, z, yaw + ( rand() - 0.5 ) * 0.09 + ( rand() < 0.5 ? Math.PI : 0 ) );
	B.batch( 'city' ).addBatch( parked.get( key ), B.frame );
	B.pop();

}

// A broken silhouette on each cluster of leaves. Use a handful of reusable
// shapes, with radial normals so individual triangles don't catch the light.
function crown( seed ) {

	const rand = mulberry32( seed ), p = [], n = [], uv = [], idx = [];
	for ( let row = 0; row <= 5; row ++ ) for ( let j = 0; j < 9; j ++ ) {

		const a = ( j + row * 0.5 ) * 2 * Math.PI / 9, t = Math.PI * row / 5;
		const r = 0.76 + rand() * 0.43;
		const x = Math.sin( t ) * Math.cos( a ), z = Math.sin( t ) * Math.sin( a ), y = Math.cos( t );
		p.push( r * x, row === 0 || row === 5 ? y : r * y, r * z );
		n.push( x, y, z );
		uv.push( j, row );
		const k = row * 9 + j, next = row * 9 + ( j + 1 ) % 9;
		if ( row > 0 && row < 5 ) idx.push( k, next, k + 9 );
		if ( row < 4 ) idx.push( next, next + 9, k + 9 );

	}
	return new Part( p, n, uv, idx );

}

// One arching palm frond with pairs of tapered leaflets drooping off the spine.
function frond() {

	const p = [], n = [], uv = [], idx = [];
	for ( let j = 0; j < 10; j ++ ) for ( const side of [ - 1, 1 ] ) {

		const t = j * 0.1, next = t + 0.13, tip = t + 0.24;
		const arch = u => u * ( 0.94 - u );
		const w = 0.04 + 0.15 * Math.sin( ( t + 0.04 ) * Math.PI ), k = p.length / 3;
		p.push( t, arch( t ), 0, next, arch( next ), 0, tip, arch( tip ) - w * 0.52, w * side );
		for ( let i = 0; i < 3; i ++ ) n.push( 2 * t - 0.78, 1, 0.46 * side );
		uv.push( t, 0, next, 0, tip, w );
		idx.push( k, k + 1, k + 2, k, k + 2, k + 1 );

	}
	return new Part( p, n, uv, idx );

}

const clusters = [ 31, 76, 118 ].map( crown ), leaf = frond();
const bark = { tint: [ 0.16, 0.105, 0.058 ], data: [ LAYER.PAINT, 2, 0.7, 0 ], segs: 6 };

// Scale one tapered primitive, so visiting more blocks can't grow the cylinder cache.
function branch( B, x, y, dx, dy, dz, radius ) {

	B.cyl( 'city', x, y, 0, 0.56, 1, 1, { ...bark, sx: radius, sz: radius, sy: Math.hypot( dx, dy, dz ),
		ry: Math.atan2( dx, dz ), rx: Math.atan2( Math.hypot( dx, dz ), dy ) } );

}

function tree( B, rand, scale, palm ) {

	const trunk = ( palm ? 4.5 + rand() * 3.7 : 1.45 + rand() * 1.45 ) * scale;
	const lean = ( rand() - 0.5 ) * scale * 0.7;
	branch( B, 0, 0, lean, trunk, 0, 0.21 * scale );
	const seed = rand() * 97, tint = rand() < 0.5 ? [ 0.093, 0.135, 0.042 ] : [ 0.145, 0.163, 0.072 ];
	const data = [ LAYER.LEAVES, seed, 0, 0 ];
	if ( palm ) {

		for ( let i = 0; i < 16; i ++ ) {

			const s = ( 1.55 + rand() * 0.78 ) * scale;
			B.part( 'city', leaf, lean, trunk, 0, { ry: seed + i * 2.4, rz: i * 0.071 - 0.38, sx: s, sy: s, sz: s,
				tint: i < 3 ? [ 0.24, 0.17, 0.077 ] : tint, data } );

		}
		return;

	}
	for ( let i = 0; i < 7; i ++ ) {

		const a = seed + i * 2.4, d = i ? ( 0.8 + rand() * 0.63 ) * scale : 0;
		const x = lean + d * Math.cos( a ), z = d * Math.sin( a );
		const h = trunk + ( i ? 0.35 + rand() * 1.1 : 1.74 ) * scale;
		const r = ( 0.88 + rand() * 0.58 ) * scale;
		branch( B, lean * 0.74, trunk * 0.74, x - lean * 0.74, h - trunk * 0.74, z, 0.075 * scale );
		B.part( 'city', clusters[ i % 3 ], x, h, z, { ry: a, sx: r, sy: r * 0.88, sz: r, tint, data } );

	}

}

// Local origin at the middle of the front wall, negative Z into the yard.
export function courtyard( B, lot, rand, look ) {

	if ( ! lot.yard || ! lot.gate ) return;
	const g = lot.gate, side = g.x > 0 ? - 1 : 1;
	const room = lot.w / 2 + Math.abs( g.x ) - g.width / 2;
	if ( lot.yard > 3.6 && room > 5.3 && rand() < 0.36 ) {

		park( B, rand, side * ( lot.w / 2 - 2.76 ), 0.075, - lot.yard / 2, 0, true );

	} else if ( room > 2.4 && rand() < ( look?.gardens ?? 0.48 ) ) {

		B.pushAt( side * ( lot.w / 2 - 1.45 ), 0.06, - lot.yard * 0.48 );
		B.cyl( 'city', 0, 0, 0, 0.66, 0.58, 0.35, { segs: 9, tint: [ 0.65, 0.42, 0.28 ], data: [ LAYER.CAST, 1, 0, 0 ] } );
		tree( B, rand, 0.55 + rand() * 0.16, rand() < ( look?.palms ?? 0.4 ) );
		B.pop();

	}

}

// A striped awning with a produce counter and stacked crates. Fit it inside
// an already reserved roadside bay, with no extra calls to the layout RNG.
function stall( B, rand ) {

	const wood = { tint: [ 0.3, 0.17, 0.085 ], data: [ LAYER.PAINT, 4, 0.4, 0 ] };
	const canvas = { tint: [ 0.8, 0.73, 0.54 ], data: [ LAYER.FABRIC, 5, 0.26, 0 ] };
	const stripe = { ...canvas, tint: rand() < 0.5 ? [ 0.51, 0.14, 0.08 ] : [ 0.05, 0.25, 0.22 ] };
	for ( const x of [ -1.8, 1.8 ] ) for ( const z of [ -1, 1 ] ) {

		B.box( 'city', x, 1.19, z, 0.075, 2.38, 0.075, wood );

	}
	for ( let i = -4; i <= 4; i ++ ) for ( const side of [ -1, 1 ] ) {

		B.box( 'city', i * 0.48, 2.51, side * 0.65, 0.48, 0.048, 1.36, { ...( i % 2 ? stripe : canvas ), rx: side * 0.28 } );

	}
	B.box( 'city', 0, 0.43, 0.8, 3.45, 0.86, 0.85, wood );
	for ( let i = -2; i <= 2; i ++ ) {

		B.box( 'city', i * 0.66, 0.96, 0.8, 0.62, 0.2, 0.78, wood );
		const tint = rand() < 0.5 ? [ 0.69, 0.28, 0.04 ] : [ 0.24, 0.35, 0.07 ];
		B.box( 'city', i * 0.66, 1.07, 0.8, 0.54, 0.075, 0.68, { ...wood, tint } );

	}
	for ( let i = 0; i < 3; i ++ ) B.box( 'city', 2.28, 0.16 + i * 0.32, 0.85, 0.72, 0.32, 0.65, { ...wood, ry: rand() * 0.2 } );

}

function verge( B, p ) {

	const rand = mulberry32( p.seed );
	B.pushAt( p.x, 0, p.z, p.angle );
	if ( p.stall ) stall( B, rand );
	else if ( p.car ) park( B, rand, 0, 0, 0, 0 );
	else tree( B, rand, p.scale, p.palm );
	B.pop();

}

// Reserve spaces while the layout grid still exists. Roads, walkways, mapped
// buildings and mission lots are already occupied. Only the seeds survive.
export function streetLife( city, add ) {

	const rand = mulberry32( 3928 ), palms = city.look?.palms ?? 0.4;
	const reserve = ( x, z, f, n, car ) => {

		const u = car ? 3.5 : 2.5, v = car ? 2 : 2.5;
		if ( city.freeShare( x, z, f, n, u, v ) !== 1 ) return;
		city.stampRect( x, z, f, n, u, v, 1 );
		const seed = Math.floor( rand() * 1e8 );
		add( { x, z, car, stall: car && seed % 8 === 0, angle: Math.atan2( - f.z, f.x ), seed,
			palm: rand() < palms, scale: 0.67 + rand() * 0.49 }, verge );

	};
	for ( const { ax, az, f, n, L, hw, cls } of city.segments ) {

		if ( cls === 'pedestrian' || cls === 'track' ) continue;
		for ( const side of [ - 1, 1 ] ) for ( let t = 6 + rand() * 6; t < L - 5; t += 8 ) {

			if ( rand() > 0.48 ) continue;
			const d = ( hw + ( hw >= 5 ? 5.5 : 3.9 ) ) * side;
			reserve( ax + f.x * t + n.x * d, az + f.z * t + n.z * d, f, n, true );

		}

	}
	const f = { x: 1, z: 0 }, n = { x: 0, z: 1 };
	// Leave the perimeter free where roads continue past the map boundary.
	const limit = city.half - 16;
	for ( let x = - limit; x < limit; x += 10 ) for ( let z = - limit; z < limit; z += 10 ) {

		if ( rand() > ( city.look?.gardens ?? 0.48 ) ) continue;
		reserve( x + rand() * 6 - 3, z + rand() * 6 - 3, f, n, false );

	}

}
