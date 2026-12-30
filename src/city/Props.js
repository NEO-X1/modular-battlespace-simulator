import { Vector3 } from '../engine/index.js';
import { gridPart, sagPoints } from './GeoBuilder.js';
import { LAYER } from './CityMaterial.js';

// Street furniture and war debris, generated into the GeoBuilder 'city' batch (cityMaterial). Every
// emitter works in the builder's current frame (y up, ground at 0) and returns what the collision
// world needs, if anything.

const pick = ( rand, a ) => a[ Math.floor( rand() * a.length ) % a.length ];
const CAR_TINTS = [ [ 0.85, 0.85, 0.82 ], [ 0.75, 0.75, 0.73 ], [ 0.2, 0.22, 0.25 ], [ 0.55, 0.12, 0.1 ], [ 0.85, 0.55, 0.15 ], [ 0.3, 0.35, 0.45 ] ];

// ---------------------------------------------------------------- power pole + wires

// Concrete or steel pole, a cross arm with insulators; returns the wire anchor points (world space)
export function powerPole( B, x, z, { height = 9, yaw = 0, tilt = 0, seed = 1, rand } ) {

	const tx = Math.sin( yaw + Math.PI / 2 ) * tilt, tz = Math.cos( yaw + Math.PI / 2 ) * tilt;
	const top = [ x + tx * height, height * Math.cos( tilt ), z + tz * height ];
	const concrete = rand() < 0.6;
	const data = concrete ? [ LAYER.CONCRETE, seed, 0.7, 0.3 ] : [ LAYER.RUST, seed, 0.7, 0.2 ];
	const tint = concrete ? [ 0.72, 0.7, 0.66 ] : [ 0.55, 0.52, 0.48 ];
	B.rod( 'city', [ x, 0, z ], top, concrete ? 0.16 : 0.1, concrete ? 0.1 : 0.08, { segs: 8, tint, data } );
	// cross arm across the street direction
	const ax = Math.cos( yaw ), az = - Math.sin( yaw );
	const armY = top[ 1 ] - 0.4;
	const a0 = [ top[ 0 ] - ax * 1.1, armY, top[ 2 ] - az * 1.1 ], a1 = [ top[ 0 ] + ax * 1.1, armY, top[ 2 ] + az * 1.1 ];
	B.beam( 'city', a0, a1, 0.08, 0.1, { tint: [ 0.4, 0.38, 0.36 ], data: [ LAYER.RUST, seed + 1, 0.7, 0.2 ] } );
	const anchors = [];
	for ( const t of [ - 0.9, - 0.3, 0.3, 0.9 ] ) {

		const p = [ top[ 0 ] + ax * t, armY + 0.05, top[ 2 ] + az * t ];
		B.cyl( 'city', p[ 0 ], p[ 1 ], p[ 2 ], 0.035, 0.05, 0.14, { segs: 6, tint: [ 0.85, 0.85, 0.82 ], data: [ LAYER.PAINT, seed, 0.5, 0 ] } );
		anchors.push( new Vector3( p[ 0 ], p[ 1 ] + 0.14, p[ 2 ] ) );

	}

	// a transformer box on some poles
	if ( rand() < 0.3 ) B.box( 'city', x + ax * 0.0, height * 0.62, z + az * 0.0 + 0.3, 0.6, 0.9, 0.5, { ry: yaw, tint: [ 0.45, 0.47, 0.45 ], data: [ LAYER.RUST, seed + 2, 0.6, 0.3 ] } );
	return { anchors, top: new Vector3( ...top ) };

}

// sagging cable between two points
export function wire( B, a, b, { sag = 0.6, radius = 0.012, seed = 1 } = {} ) {

	const n = Math.max( 6, Math.round( a.distanceTo( b ) / 1.5 ) );
	const pts = sagPoints( [ a.x, a.y, a.z ], [ b.x, b.y, b.z ], sag, n );
	B.tube( 'wire', pts, radius, { radial: 4, tint: [ 0.08, 0.08, 0.08 ], data: [ LAYER.PAINT, seed, radius, 0 ] } );

}

// ---------------------------------------------------------------- burnt car

// A sedan: burnt out (rusted shell, no glass, sitting on its rims) or wrecked (dusty paint, holes).
// Local frame: length along x, centred; returns the collision box.
export function car( B, x, z, yaw, { rand, burnt = true, seed = 1 } ) {

	const L = 4.4, W = 1.75;
	const data = burnt ? [ LAYER.RUST, seed, 1, 1 ] : [ LAYER.PAINT, seed, 1, 0.6 ];
	const tint = burnt ? [ 0.42, 0.36, 0.32 ] : pick( rand, CAR_TINTS );
	const lift = burnt ? 0.12 : 0.3;
	const roll = ( rand() - 0.5 ) * 0.08, pitch = ( rand() - 0.5 ) * 0.06;
	B.pushAt( x, 0, z, yaw, roll, pitch );
	// body: sill, the boxy middle, bonnet and boot a little lower
	B.box( 'city', 0, lift + 0.32, 0, L, 0.5, W, { tint, data } );
	B.box( 'city', 1.45, lift + 0.62, 0, 1.4, 0.12, W - 0.06, { rz: - 0.06, tint, data } );
	B.box( 'city', - 1.6, lift + 0.62, 0, 1.1, 0.12, W - 0.06, { rz: 0.05, tint, data } );
	// cabin pillars and roof (no glass)
	const roofY = lift + 1.22;
	for ( const [ px0, px1 ] of [ [ 0.75, 0.25 ], [ - 1.05, - 0.75 ] ] ) {

		for ( const s of [ - 1, 1 ] ) B.beam( 'city', [ px0, lift + 0.66, s * ( W / 2 - 0.06 ) ], [ px1, roofY, s * ( W / 2 - 0.12 ) ], 0.06, 0.07, { tint, data } );

	}

	B.box( 'city', - 0.25, roofY + 0.03, 0, 1.1, 0.06, W - 0.2, { tint, data } );
	// seats (springs only when burnt)
	const seat = burnt ? [ LAYER.RUST, seed + 3, 1, 1 ] : [ LAYER.FABRIC, seed + 3, 1, 0.5 ];
	const st = burnt ? [ 0.25, 0.2, 0.18 ] : [ 0.25, 0.22, 0.2 ];
	B.box( 'city', 0.1, lift + 0.65, 0, 0.5, 0.18, W - 0.3, { tint: st, data: seat } );
	B.box( 'city', - 0.9, lift + 0.65, 0, 0.5, 0.18, W - 0.3, { tint: st, data: seat } );
	B.box( 'city', - 0.12, lift + 0.95, 0, 0.12, 0.55, W - 0.3, { rz: - 0.15, tint: st, data: seat } );
	// wheels: rims only when burnt
	for ( const [ wx, wz ] of [ [ 1.35, 1 ], [ 1.35, - 1 ], [ - 1.3, 1 ], [ - 1.3, - 1 ] ] ) {

		const r = burnt ? 0.24 : 0.32;
		B.cyl( 'city', wx, r, wz * ( W / 2 - 0.12 ), r, r, 0.2, { rx: Math.PI / 2, segs: 12, tint: burnt ? [ 0.35, 0.3, 0.27 ] : [ 0.08, 0.08, 0.08 ], data: burnt ? [ LAYER.RUST, seed, 1, 1 ] : [ LAYER.PAINT, seed, 1, 0.3 ] } );

	}

	B.pop();
	return { center: new Vector3( x, 0.8, z ), half: new Vector3( L / 2, 0.8, W / 2 ), yaw };

}

// ---------------------------------------------------------------- barriers

// T-wall (concrete blast wall) segment: 1.2 m wide, 3.6 m tall
export function tWall( B, x, z, yaw, { seed = 1, tilt = 0 } = {} ) {

	const data = [ LAYER.CAST, seed, 0.8, 0.3 ];
	const tint = [ 0.85, 0.83, 0.79 ];
	B.pushAt( x, 0, z, yaw, 0, tilt );
	B.box( 'city', 0, 0.2, 0, 1.2, 0.4, 1.4, { tint, data } );
	B.box( 'city', 0, 2.0, 0, 1.2, 3.2, 0.24, { tint, data } );
	B.box( 'city', 0, 3.55, 0, 1.2, 0.1, 0.16, { tint, data } );
	B.pop();
	return { center: new Vector3( x, 1.8, z ), half: new Vector3( 0.6, 1.8, 0.7 ), yaw };

}

// Jersey barrier (0.8 m tall)
export function jersey( B, x, z, yaw, { seed = 1 } = {} ) {

	const data = [ LAYER.CONCRETE, seed, 0.9, 0.4 ];
	const tint = [ 0.85, 0.83, 0.79 ];
	B.pushAt( x, 0, z, yaw );
	B.box( 'city', 0, 0.12, 0, 3.0, 0.24, 0.6, { tint, data } );
	B.box( 'city', 0, 0.5, 0, 3.0, 0.56, 0.24, { tint, data } );
	B.pop();
	return { center: new Vector3( x, 0.4, z ), half: new Vector3( 1.5, 0.4, 0.3 ), yaw };

}

// sandbag wall along local x, `len` long, `rows` high
export function sandbags( B, x, z, yaw, len, rows, { rand, seed = 1 } ) {

	const data = [ LAYER.FABRIC, seed, 0.8, 0.2 ];
	B.pushAt( x, 0, z, yaw );
	const bl = 0.55, bh = 0.16, bd = 0.32;
	for ( let r = 0; r < rows; r ++ ) {

		const n = Math.floor( len / bl );
		const off = ( r % 2 ) * bl * 0.5;
		for ( let k = 0; k < n; k ++ ) {

			const t = 0.92 + rand() * 0.1;
			const tint = [ 0.46 * t, 0.4 * t, 0.3 * t ];
			for ( const zz of [ - bd * 0.55, bd * 0.55 ] ) {

				B.box( 'city', - len / 2 + off + ( k + 0.5 ) * bl, bh * 0.5 + r * bh * 0.92, zz, bl * 0.96, bh, bd, { ry: ( rand() - 0.5 ) * 0.12, rz: ( rand() - 0.5 ) * 0.06, tint, data } );

			}

		}

	}

	B.pop();
	return { center: new Vector3( x, rows * bh * 0.46, z ), half: new Vector3( len / 2, rows * bh * 0.46, bd * 1.1 ), yaw };

}

// ---------------------------------------------------------------- rubble

// A heap of broken concrete: a lumpy mound and chunks on it, rebar sticking out. Returns { x, z, r, h }.
export function rubbleHeap( B, x, z, r, h, { rand, seed = 1, brick = false } ) {

	const base = [ LAYER.RUBBLE, seed, 1, 0.5 ];
	const tint = [ 0.72, 0.7, 0.67 ];
	const ph = ( a, d ) => {

		// mound profile with lumps
		const k = Math.max( 0, 1 - d * d );
		const lump = Math.sin( a * 3 + seed ) * 0.12 + Math.sin( a * 7 + seed * 2.3 ) * 0.06;
		return h * k * ( 1 + lump );

	};

	const N = 10, M = 5;
	const part = gridPart( N, M, ( i, j ) => {

		const a = ( i / N ) * Math.PI * 2, d = j / M;
		const rr = r * d * ( 1 + Math.sin( a * 2 + seed ) * 0.15 );
		const y = ph( a, d );
		// normal from the slope
		const dy = - 2 * d * h / r;
		const nx = Math.cos( a ) * - dy, nz = Math.sin( a ) * - dy;
		const l = Math.hypot( nx, 1, nz );
		return { p: [ Math.cos( a ) * rr, y, Math.sin( a ) * rr ], n: [ nx / l, 1 / l, nz / l ], uv: [ a, d ] };

	} );
	B.part( 'city', part, x, - 0.02, z, { tint, data: base } );
	const nChunks = Math.round( 14 + r * r * 4 );
	for ( let k = 0; k < nChunks; k ++ ) {

		const a = rand() * Math.PI * 2, d = Math.sqrt( rand() ) * 0.95;
		const s = ( 0.08 + Math.pow( rand(), 2 ) * 0.5 ) * Math.min( 1.3, 0.6 + r * 0.25 );
		const cy = ph( a, d ) + s * 0.15;
		const layer = brick && rand() < 0.4 ? LAYER.STONE : pick( rand, [ LAYER.CONCRETE, LAYER.CONCRETE_WALL, LAYER.RUBBLE, LAYER.REBAR, LAYER.CAST ] );
		B.box( 'city', x + Math.cos( a ) * r * d, cy, z + Math.sin( a ) * r * d, s * ( 0.8 + rand() * 0.8 ), s * ( 0.3 + rand() * 0.5 ), s * ( 0.6 + rand() * 0.7 ), {
			ry: rand() * 6.28, rx: ( rand() - 0.5 ) * 1.2, rz: ( rand() - 0.5 ) * 1.2, tint, data: [ layer, seed + k, 1, 0.5 ],
		} );

	}

	for ( let k = 0; k < Math.round( r * 2 ); k ++ ) {

		const a = rand() * Math.PI * 2, d = rand() * 0.7;
		const p0 = [ x + Math.cos( a ) * r * d, ph( a, d ) * 0.8, z + Math.sin( a ) * r * d ];
		const p1 = [ p0[ 0 ] + ( rand() - 0.5 ) * 1.4, p0[ 1 ] + 0.3 + rand() * 0.9, p0[ 2 ] + ( rand() - 0.5 ) * 1.4 ];
		B.rod( 'city', p0, p1, 0.01, 0.01, { segs: 4, tint: [ 0.45, 0.35, 0.3 ], data: [ LAYER.RUST, seed + k, 1, 1 ] } );

	}

	return { x, z, r, h };

}

// small debris scattered over an area (no collision): chunks, bricks, bits of slab
export function scatterDebris( B, x0, x1, z0, z1, count, { rand, seed = 1, avoid = null } ) {

	for ( let k = 0; k < count; k ++ ) {

		const x = x0 + rand() * ( x1 - x0 ), z = z0 + rand() * ( z1 - z0 );
		if ( avoid && avoid( x, z ) ) continue;
		const s = 0.06 + Math.pow( rand(), 4 ) * 0.26;
		const t = 0.55 + rand() * 0.25;
		B.box( 'city', x, s * 0.12, z, s * ( 0.8 + rand() ), s * ( 0.25 + rand() * 0.35 ), s * ( 0.6 + rand() * 0.8 ), {
			ry: rand() * 6.28, rx: ( rand() - 0.5 ) * 0.7, rz: ( rand() - 0.5 ) * 0.7,
			tint: [ t, t * 0.98, t * 0.95 ], data: [ pick( rand, [ LAYER.CONCRETE, LAYER.RUBBLE, LAYER.CONCRETE_WALL, LAYER.CAST ] ), seed + k, 1, 0.4 ],
		} );

	}

}

// ---------------------------------------------------------------- street lamp

export function streetLamp( B, x, z, yaw, { seed = 1, broken = false } = {} ) {

	const data = [ LAYER.PAINT, seed, 0.8, 0.3 ];
	const tint = [ 0.32, 0.34, 0.33 ];
	const h = 7.5;
	const lean = broken ? 0.25 : 0;
	const top = [ x + Math.sin( yaw ) * lean * h, h * Math.cos( lean ), z + Math.cos( yaw ) * lean * h ];
	B.rod( 'city', [ x, 0, z ], top, 0.09, 0.06, { segs: 8, tint, data } );
	const ax = Math.sin( yaw ) * 1.6, az = Math.cos( yaw ) * 1.6;
	const end = [ top[ 0 ] + ax, top[ 1 ] + 0.2, top[ 2 ] + az ];
	B.rod( 'city', top, end, 0.04, 0.04, { segs: 6, tint, data } );
	B.box( 'city', end[ 0 ], end[ 1 ] - 0.08, end[ 2 ], 0.55, 0.14, 0.28, { ry: yaw + Math.PI / 2, tint, data } );

}
