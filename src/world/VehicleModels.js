import { Builder, Part, lathePart } from '../city/GeoBuilder.js';
import { LAYER } from '../city/CityMaterial.js';
import { BED } from './CarModels.js';

// real models (CarModels.loadCars), used for the kinds they cover
let scanned = null;
export function setScannedCars( cars ) {

	scanned = cars;

}

export function scannedFor( kind, vi ) {

	const list = scanned && scanned.byKind[ kind ];
	return list ? list[ vi % list.length ] : null;

}

// a real model's triangles into the builder's 'veh' batch (its colours as the tint): vdata = [ SCAN, vehicle, zone, 0 ]
function scannedBody( B, m, vi ) {

	const batch = B.batch( 'veh' );
	const V = scanned.verts, I = scanned.index;
	const base = batch.vcount;
	for ( let v = m.vertexStart; v < m.vertexStart + m.vertexCount; v ++ ) {

		const o = v * 10;
		batch.pos.push( V[ o ], V[ o + 1 ], V[ o + 2 ] );
		batch.nrm.push( V[ o + 3 ], V[ o + 4 ], V[ o + 5 ] );
		batch.uv.push( V[ o ], V[ o + 1 ] );
		batch.tint.push( V[ o + 6 ], V[ o + 7 ], V[ o + 8 ] );
		batch.data.push( LAYER.SCAN, vi, V[ o + 9 ], 0 );

	}

	for ( let i = m.indexStart; i < m.indexStart + m.indexCount; i ++ ) batch.idx.push( I[ i ] - m.vertexStart + base );
	batch.vcount += m.vertexCount;

}

// Vehicles as real geometry: lofted bodies (a smooth surface through dozens of cross sections along the
// car, with wheel arches, a glazed greenhouse and pillars), lathed tyres and rims, lamps, grilles,
// bumpers, mirrors, plates, seats; pickups with a load bed; the technical's DShK on its pedestal; box
// vans, cargo trucks and the fuel bowser's tank.
//
// Local frame: x forward (front at +x), y up (ground 0), z to the car's right (x cross y). Every vertex carries vdata = [ layer, vehicle index, zone, 0 ]: the zone
// drives the thermal signature (VZ), the vehicle index the per-vehicle state (engine, tyres, burn, char).

export const VZ = { BODY: 0, ENGINE: 1, EXHAUST: 2, TYRE: 3, CABIN: 4, GUN: 5, CARGO: 6 };

// ---------------------------------------------------------------- loft

const smooth = ( a, b, t ) => a + ( b - a ) * ( t * t * ( 3 - 2 * t ) );

// key stations [ x, value ] -> value at x (smooth between keys)
function track( keys, x ) {

	if ( x <= keys[ 0 ][ 0 ] ) return keys[ 0 ][ 1 ];
	for ( let i = 1; i < keys.length; i ++ ) {

		if ( x <= keys[ i ][ 0 ] ) {

			const [ x0, v0 ] = keys[ i - 1 ], [ x1, v1 ] = keys[ i ];
			return smooth( v0, v1, ( x - x0 ) / Math.max( x1 - x0, 1e-6 ) );

		}

	}

	return keys[ keys.length - 1 ][ 1 ];

}

// Half cross section (right side, bottom centre -> roof centre): 10 points [ y, z ] and their zone
// tags ( 'paint' | 'glass' ).
function section( s ) {

	const { yb, belt, top, hw, rw, glassSide, glassTop } = s;
	const r = Math.min( 0.09, ( belt - yb ) * 0.25 );
	const gh = top - belt; // greenhouse height
	const pts = [
		[ yb, 0 ],
		[ yb, hw - r ],
		[ yb + r * 0.7, hw - 0.01 ],
		[ ( yb + belt ) * 0.5, hw + 0.025 ],
		[ belt - 0.05, hw ],
		[ belt, hw - 0.035 ],
	];
	if ( gh > 0.12 ) {

		pts.push( [ belt + gh * 0.45, ( hw - 0.06 ) * 0.55 + rw * 0.45 ], [ top - 0.05, rw ], [ top, rw - 0.08 ], [ top + 0.025, 0 ] );

	} else {

		// bonnet / boot: the top rolls over from the shoulder
		pts.push( [ top - 0.012, hw - 0.12 ], [ top + 0.005, hw - 0.3 ], [ top + 0.015, hw * 0.45 ], [ top + 0.022, 0 ] );

	}

	const tags = pts.map( ( _, i ) => {

		if ( gh <= 0.12 ) return 'paint';
		if ( i === 6 || i === 7 ) return glassSide ? 'glass' : 'paint';
		if ( i >= 8 ) return glassTop ? 'glass' : 'paint';
		return 'paint';

	} );
	return { pts, tags };

}

// Loft a body along x from x0 to x1 with `n` stations; params( x ) -> section parameters + zone.
// Emits the surface and end caps into batch `key` of builder B, in B's current frame.
function loft( B, key, x0, x1, n, params, { tint, vi, glassTint = [ 1, 1, 1 ] } ) {

	const rows = [];
	for ( let i = 0; i <= n; i ++ ) {

		// stations bunched toward the ends (the nose and tail curve fastest)
		const u = i / n;
		const x = x0 + ( x1 - x0 ) * ( 0.5 - 0.5 * Math.cos( u * Math.PI ) );
		const p = params( x );
		const { pts, tags } = section( p );
		const ring = [], rtag = [];
		for ( let j = 0; j < pts.length; j ++ ) {

			ring.push( [ x, pts[ j ][ 0 ], pts[ j ][ 1 ] ] );
			rtag.push( tags[ j ] );

		}

		for ( let j = pts.length - 2; j >= 1; j -- ) {

			ring.push( [ x, pts[ j ][ 0 ], - pts[ j ][ 1 ] ] );
			rtag.push( tags[ j ] );

		}

		rows.push( { ring, rtag, zone: p.zone ?? VZ.BODY } );

	}

	const R = rows[ 0 ].ring.length;
	const P = ( i, j ) => rows[ Math.max( 0, Math.min( n, i ) ) ].ring[ ( ( j % R ) + R ) % R ];
	const pos = [], nrm = [], uv = [], idx = [], tintArr = [], data = [];
	for ( let i = 0; i <= n; i ++ ) {

		for ( let j = 0; j <= R; j ++ ) {

			const p = P( i, j );
			// normal: cross of the along-body and around-section tangents
			const a = P( i + 1, j ), b = P( i - 1, j ), c = P( i, j + 1 ), d = P( i, j - 1 );
			const tx = [ a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ] ];
			const ty = [ c[ 0 ] - d[ 0 ], c[ 1 ] - d[ 1 ], c[ 2 ] - d[ 2 ] ];
			let nx = ty[ 1 ] * tx[ 2 ] - ty[ 2 ] * tx[ 1 ], ny = ty[ 2 ] * tx[ 0 ] - ty[ 0 ] * tx[ 2 ], nz = ty[ 0 ] * tx[ 1 ] - ty[ 1 ] * tx[ 0 ];
			const l = Math.hypot( nx, ny, nz ) || 1;
			nx /= l; ny /= l; nz /= l;
			// outward: away from the section centre
			const cy = ( rows[ i ].ring[ 0 ][ 1 ] + rows[ i ].ring[ Math.floor( R / 2 ) ][ 1 ] ) / 2;
			if ( nx * 0 + ny * ( p[ 1 ] - cy ) + nz * p[ 2 ] < 0 ) {

				nx = - nx; ny = - ny; nz = - nz;

			}

			pos.push( p[ 0 ], p[ 1 ], p[ 2 ] );
			nrm.push( nx, ny, nz );
			uv.push( p[ 0 ], p[ 1 ] );
			const glass = rows[ i ].rtag[ j % R ] === 'glass';
			tintArr.push( ...( glass ? glassTint : tint ) );
			data.push( glass ? LAYER.GLASS : LAYER.PAINT, vi, glass ? VZ.CABIN : rows[ i ].zone, 0 );

		}

	}

	const W = R + 1;
	for ( let i = 0; i < n; i ++ ) for ( let j = 0; j < R; j ++ ) {

		const a = i * W + j, b = a + 1, c = a + W, d = c + 1;
		idx.push( a, c, b, b, c, d );

	}

	const batch = B.batch( key );
	appendRaw( batch, B, pos, nrm, uv, tintArr, data, idx, true );
	// end caps (bumper faces): fans from each end ring's centroid
	for ( const end of [ 0, n ] ) {

		const ring = rows[ end ].ring;
		const c = ring.reduce( ( s, p ) => [ s[ 0 ] + p[ 0 ] / R, s[ 1 ] + p[ 1 ] / R, s[ 2 ] + p[ 2 ] / R ], [ 0, 0, 0 ] );
		const sx = end === 0 ? - 1 : 1;
		const cp = [ ...c ], cn = [ sx, 0, 0 ];
		const p2 = [ ...cp ], n2 = [ ...cn ], u2 = [ 0, 0 ], t2 = [ ...tint ], d2 = [ LAYER.PAINT, vi, rows[ end ].zone, 0 ];
		const fi = [];
		for ( let j = 0; j < R; j ++ ) {

			p2.push( ...ring[ j ] );
			n2.push( ...cn );
			u2.push( ring[ j ][ 2 ], ring[ j ][ 1 ] );
			t2.push( ...tint );
			d2.push( LAYER.PAINT, vi, rows[ end ].zone, 0 );

		}

		for ( let j = 0; j < R; j ++ ) {

			const a = 1 + j, b = 1 + ( ( j + 1 ) % R );
			if ( sx > 0 ) fi.push( 0, a, b );
			else fi.push( 0, b, a );

		}

		appendRaw( batch, B, p2, n2, u2, t2, d2, fi, true );

	}

}

// raw triangles into a batch through the builder's current frame; `fixWinding` flips triangles whose
// winding disagrees with the vertex normals
function appendRaw( batch, B, pos, nrm, uv, tint, data, idx, fixWinding ) {

	const e = B.frame.elements;
	const base = batch.vcount;
	const nv = pos.length / 3;
	for ( let i = 0; i < nv; i ++ ) {

		const x = pos[ i * 3 ], y = pos[ i * 3 + 1 ], z = pos[ i * 3 + 2 ];
		batch.pos.push( e[ 0 ] * x + e[ 4 ] * y + e[ 8 ] * z + e[ 12 ], e[ 1 ] * x + e[ 5 ] * y + e[ 9 ] * z + e[ 13 ], e[ 2 ] * x + e[ 6 ] * y + e[ 10 ] * z + e[ 14 ] );
		const nx = nrm[ i * 3 ], ny = nrm[ i * 3 + 1 ], nz = nrm[ i * 3 + 2 ];
		const tx = e[ 0 ] * nx + e[ 4 ] * ny + e[ 8 ] * nz, ty = e[ 1 ] * nx + e[ 5 ] * ny + e[ 9 ] * nz, tz = e[ 2 ] * nx + e[ 6 ] * ny + e[ 10 ] * nz;
		const l = Math.hypot( tx, ty, tz ) || 1;
		batch.nrm.push( tx / l, ty / l, tz / l );
		batch.uv.push( uv[ i * 2 ], uv[ i * 2 + 1 ] );
		batch.tint.push( tint[ i * 3 ], tint[ i * 3 + 1 ], tint[ i * 3 + 2 ] );
		batch.data.push( data[ i * 4 ], data[ i * 4 + 1 ], data[ i * 4 + 2 ], data[ i * 4 + 3 ] );

	}

	for ( let k = 0; k < idx.length; k += 3 ) {

		let a = idx[ k ], b = idx[ k + 1 ], c = idx[ k + 2 ];
		if ( fixWinding ) {

			const P = ( i ) => [ pos[ i * 3 ], pos[ i * 3 + 1 ], pos[ i * 3 + 2 ] ];
			const pa = P( a ), pb = P( b ), pc = P( c );
			const u = [ pb[ 0 ] - pa[ 0 ], pb[ 1 ] - pa[ 1 ], pb[ 2 ] - pa[ 2 ] ], v = [ pc[ 0 ] - pa[ 0 ], pc[ 1 ] - pa[ 1 ], pc[ 2 ] - pa[ 2 ] ];
			const fn = [ u[ 1 ] * v[ 2 ] - u[ 2 ] * v[ 1 ], u[ 2 ] * v[ 0 ] - u[ 0 ] * v[ 2 ], u[ 0 ] * v[ 1 ] - u[ 1 ] * v[ 0 ] ];
			const sn = nrm[ a * 3 ] + nrm[ b * 3 ] + nrm[ c * 3 ], sy = nrm[ a * 3 + 1 ] + nrm[ b * 3 + 1 ] + nrm[ c * 3 + 1 ], sz = nrm[ a * 3 + 2 ] + nrm[ b * 3 + 2 ] + nrm[ c * 3 + 2 ];
			if ( fn[ 0 ] * sn + fn[ 1 ] * sy + fn[ 2 ] * sz < 0 ) {

				const t = b; b = c; c = t;

			}

		}

		batch.idx.push( base + a, base + b, base + c );

	}

	batch.vcount += nv;

}

// ---------------------------------------------------------------- parts

const TYRE = ( R, w ) => [ [ R * 0.68, - w / 2 ], [ R * 0.9, - w / 2 ], [ R * 0.98, - w * 0.42 ], [ R, - w * 0.2 ], [ R, w * 0.2 ], [ R * 0.98, w * 0.42 ], [ R * 0.9, w / 2 ], [ R * 0.68, w / 2 ] ];

// wheel at local (x, R, z): tyre + rim + hub + 5 spokes; side: +1 right / -1 left
function wheel( B, x, z, R, w, side, vi, { burnt = false, rimTint = [ 0.62, 0.62, 0.6 ] } = {} ) {

	B.pushAt( x, R, z, 0, Math.PI / 2 * side );
	if ( ! burnt ) B.part( 'veh', lathePart( TYRE( R, w ), 22 ), 0, 0, 0, { tint: [ 1, 1, 1 ], data: [ LAYER.RUBBER, vi, VZ.TYRE, 0 ] } );
	const rd = [ LAYER.PAINT, vi, burnt ? VZ.BODY : VZ.TYRE, 0 ];
	const rt = burnt ? [ 0.35, 0.3, 0.27 ] : rimTint;
	const rr = R * 0.66;
	// rim dish (outer face toward +y in the wheel frame = outward)
	B.part( 'veh', lathePart( [ [ rr, - w * 0.3 ], [ rr * 0.98, w * 0.38 ], [ rr * 0.55, w * 0.42 ], [ rr * 0.3, w * 0.47 ], [ 0.001, w * 0.47 ] ], 18 ), 0, 0, 0, { tint: rt, data: rd } );
	for ( let k = 0; k < 5; k ++ ) {

		const a = k / 5 * Math.PI * 2;
		B.box( 'veh', Math.cos( a ) * rr * 0.55, w * 0.46, Math.sin( a ) * rr * 0.55, rr * 0.5, 0.025, 0.07, { ry: - a, tint: rt.map( ( c ) => c * 0.85 ), data: rd } );

	}

	B.pop();

}

const lamp = ( B, x, y, z, sx, sy, sz, color, vi, o = {} ) => B.box( 'veh', x, y, z, sx, sy, sz, { ...o, tint: color, data: [ LAYER.LAMP, vi, VZ.BODY, 0 ] } );
const dark = ( B, x, y, z, sx, sy, sz, vi, o = {} ) => B.box( 'veh', x, y, z, sx, sy, sz, { ...o, tint: [ 0.05, 0.05, 0.05 ], data: [ LAYER.PAINT, vi, o.zone ?? VZ.BODY, 0 ] } );

// seats, dash, steering wheel (seen through the glass)
function interior( B, x0, x1, belt, hw, vi ) {

	const t = [ 0.16, 0.15, 0.14 ];
	const d = [ LAYER.FABRIC, vi, VZ.CABIN, 0 ];
	B.box( 'veh', x1 - 0.12, belt - 0.05, 0, 0.35, 0.18, hw * 1.8, { tint: [ 0.1, 0.1, 0.1 ], data: [ LAYER.PAINT, vi, VZ.CABIN, 0 ] } );
	for ( const sz of [ - 1, 1 ] ) {

		B.box( 'veh', x1 - 0.85, belt - 0.32, sz * hw * 0.45, 0.5, 0.14, 0.48, { tint: t, data: d } );
		B.box( 'veh', x1 - 1.1, belt - 0.02, sz * hw * 0.45, 0.12, 0.6, 0.46, { rz: 0.2, tint: t, data: d } );

	}

	if ( x1 - x0 > 1.8 ) B.box( 'veh', x0 + 0.45, belt - 0.3, 0, 0.5, 0.14, hw * 1.7, { tint: t, data: d } );
	B.cyl( 'veh', x1 - 0.5, belt + 0.02, hw * 0.45, 0.17, 0.17, 0.03, { rz: Math.PI / 2 - 0.4, segs: 14, tint: [ 0.08, 0.08, 0.08 ], data: [ LAYER.PAINT, vi, VZ.CABIN, 0 ] } );

}

function mirrors( B, x, y, hw, tint, vi ) {

	for ( const s of [ - 1, 1 ] ) {

		B.box( 'veh', x, y, s * ( hw + 0.1 ), 0.06, 0.03, 0.14, { tint, data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] } );
		B.box( 'veh', x - 0.02, y + 0.03, s * ( hw + 0.2 ), 0.08, 0.12, 0.16, { tint, data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] } );

	}

}

// ---------------------------------------------------------------- models

// Saloon (a Kia / Hyundai shape): 4.45 m
function sedan( B, vi, o ) {

	const L = 4.45, H = 0.76, hw = 0.86;
	const xf = L / 2, xr = - L / 2, wx = 1.32, wr = 0.31;
	const arch = ( x, yb ) => {

		let y = yb;
		for ( const c of [ wx, - wx + 0.05 ] ) {

			const d = Math.abs( x - c );
			if ( d < wr + 0.07 ) y = Math.max( y, wr + Math.sqrt( Math.max( 0, ( wr + 0.07 ) ** 2 - d * d ) ) - 0.02 );

		}

		return y;

	};

	loft( B, 'veh', xr, xf, 64, ( x ) => {

		const top = track( [ [ xr, 0.86 ], [ xr + 0.25, 0.98 ], [ - 1.25, 1.0 ], [ - 0.95, 1.18 ], [ - 0.55, 1.42 ], [ 0.45, 1.44 ], [ 0.95, 1.06 ], [ 1.15, 0.99 ], [ xf - 0.3, 0.92 ], [ xf, 0.76 ] ], x );
		return {
			yb: arch( x, track( [ [ xr, 0.42 ], [ xr + 0.3, 0.3 ], [ xf - 0.35, 0.3 ], [ xf, 0.4 ] ], x ) ),
			belt: Math.min( top, H + 0.2 + track( [ [ xr, - 0.06 ], [ 0, 0 ], [ xf, - 0.05 ] ], x ) ),
			top,
			hw: hw * track( [ [ xr, 0.9 ], [ xr + 0.4, 1 ], [ xf - 0.45, 1 ], [ xf, 0.9 ] ], x ),
			rw: hw - 0.17,
			// glass: windscreen and rear window across the top, side glass except at the pillars
			glassTop: ( x > 0.5 && x < 0.93 ) || ( x < - 0.6 && x > - 0.92 ),
			glassSide: x > - 0.9 && x < 0.92 && Math.abs( x + 0.02 ) > 0.05 && Math.abs( x - 0.88 ) > 0.04 && Math.abs( x + 0.86 ) > 0.04,
			zone: x > 1.0 ? VZ.ENGINE : VZ.BODY,
		};

	}, { tint: o.tint, vi, glassTint: [ 1, 1, 1 ] } );
	details( B, vi, o, { xf, xr, hw, wx, wr, beltF: 0.95, beltR: 0.9 } );
	interior( B, - 0.85, 0.75, 1.0, hw, vi );
	mirrors( B, 0.78, 1.05, hw - 0.05, o.tint, vi );
	for ( const s of [ - 1, 1 ] ) {

		wheel( B, wx, s * ( hw - 0.1 ), wr, 0.2, s, vi, o );
		wheel( B, - wx + 0.05, s * ( hw - 0.1 ), wr, 0.2, s, vi, o );

	}

}

// lamps, grille, bumpers, plates, exhaust
function details( B, vi, o, { xf, xr, hw, beltF, beltR, bumperY = 0.42 } ) {

	const bt = o.burnt ? [ 0.3, 0.28, 0.26 ] : [ 0.12, 0.12, 0.12 ];
	for ( const s of [ - 1, 1 ] ) {

		lamp( B, xf - 0.02, beltF - 0.12, s * ( hw - 0.22 ), 0.06, 0.12, 0.3, [ 0.95, 0.95, 0.9 ], vi );
		lamp( B, xr + 0.02, beltR - 0.14, s * ( hw - 0.2 ), 0.06, 0.14, 0.26, [ 0.8, 0.08, 0.06 ], vi );

	}

	dark( B, xf - 0.01, beltF - 0.14, 0, 0.05, 0.12, hw * 0.75, vi, { zone: VZ.ENGINE } );
	for ( let k = 0; k < 4; k ++ ) B.box( 'veh', xf + 0.01, beltF - 0.19 + k * 0.035, 0, 0.02, 0.012, hw * 0.72, { tint: [ 0.4, 0.4, 0.4 ], data: [ LAYER.PAINT, vi, VZ.ENGINE, 0 ] } );
	B.box( 'veh', xf + 0.03, bumperY, 0, 0.12, 0.16, hw * 1.95, { tint: bt, data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] } );
	B.box( 'veh', xr - 0.03, bumperY + 0.02, 0, 0.12, 0.16, hw * 1.95, { tint: bt, data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] } );
	B.box( 'veh', xf + 0.1, bumperY, 0, 0.01, 0.11, 0.48, { tint: [ 0.9, 0.9, 0.85 ], data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] } );
	B.box( 'veh', xr - 0.1, bumperY + 0.14, 0, 0.01, 0.11, 0.48, { tint: [ 0.9, 0.9, 0.85 ], data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] } );
	B.rod( 'veh', [ xr - 0.05, 0.27, - hw * 0.5 ], [ xr + 0.4, 0.27, - hw * 0.5 ], 0.03, 0.03, { segs: 8, tint: [ 0.3, 0.3, 0.3 ], data: [ LAYER.RUST, vi, VZ.EXHAUST, 0 ] } );

}

// Pickup (a Hilux / D-Max shape) and the technical: crew cab + open bed, 5.2 m
function pickup( B, vi, o, gun ) {

	const L = 5.2, hw = 0.9, xf = L / 2, xr = - L / 2, xc = - 0.35, wx = 1.55, wr = 0.37;
	const arch = ( x, yb ) => {

		let y = yb;
		for ( const c of [ wx, - 1.45 ] ) {

			const d = Math.abs( x - c );
			if ( d < wr + 0.08 ) y = Math.max( y, wr + 0.12 + Math.sqrt( Math.max( 0, ( wr + 0.08 ) ** 2 - d * d ) ) - 0.02 );

		}

		return y;

	};

	// cab and bonnet
	loft( B, 'veh', xc, xf, 48, ( x ) => {

		const top = track( [ [ xc, 1.82 ], [ xc + 0.08, 1.84 ], [ 0.95, 1.86 ], [ 1.45, 1.22 ], [ 1.65, 1.16 ], [ xf - 0.25, 1.1 ], [ xf, 0.95 ] ], x );
		return {
			yb: arch( x, track( [ [ xc, 0.5 ], [ xf - 0.4, 0.5 ], [ xf, 0.62 ] ], x ) ),
			belt: Math.min( top, 1.2 ),
			top,
			hw: hw * track( [ [ xc, 1 ], [ xf - 0.4, 1 ], [ xf, 0.93 ] ], x ),
			rw: hw - 0.14,
			glassTop: x > 1.0 && x < 1.42,
			glassSide: x > xc + 0.12 && x < 1.4 && Math.abs( x - 0.35 ) > 0.05 && Math.abs( x - 1.36 ) > 0.04,
			zone: x > 1.45 ? VZ.ENGINE : VZ.BODY,
		};

	}, { tint: o.tint, vi } );
	// bed: floor, sides with rails, tailgate, the cab's back wall
	const bt = o.tint, bd = [ LAYER.PAINT, vi, VZ.CARGO, 0 ];
	const bed0 = xr + 0.05, bed1 = xc - 0.05, by = 0.92, bh = 0.5;
	B.box( 'veh', ( bed0 + bed1 ) / 2, by, 0, bed1 - bed0, 0.06, hw * 1.9, { tint: bt.map( ( c ) => c * 0.8 ), data: bd } );
	for ( const s of [ - 1, 1 ] ) {

		B.box( 'veh', ( bed0 + bed1 ) / 2, by + bh / 2 - 0.15, s * ( hw - 0.03 ), bed1 - bed0, bh + 0.25, 0.06, { tint: bt, data: bd } );
		B.box( 'veh', ( bed0 + bed1 ) / 2, by + bh + 0.13, s * ( hw - 0.03 ), bed1 - bed0, 0.05, 0.1, { tint: bt.map( ( c ) => c * 0.9 ), data: bd } );
		// lower body under the bed, cut by the rear arch
		B.box( 'veh', ( bed0 + bed1 ) / 2 + 0.55, 0.7, s * ( hw - 0.03 ), bed1 - bed0 - 1.1 - 0.1, 0.42, 0.06, { tint: bt, data: bd } );
		B.box( 'veh', bed0 + 0.18, 0.7, s * ( hw - 0.03 ), 0.36, 0.42, 0.06, { tint: bt, data: bd } );
		// wheel tubs in the bed
		B.box( 'veh', - 1.45, by + 0.18, s * ( hw - 0.25 ), 0.85, 0.3, 0.38, { tint: bt.map( ( c ) => c * 0.75 ), data: bd } );

	}

	B.box( 'veh', bed0 + 0.03, by + bh / 2 - 0.05, 0, 0.06, bh + 0.1, hw * 1.95, { tint: bt, data: bd } );
	B.box( 'veh', bed1, by + bh / 2, 0, 0.05, bh + 0.15, hw * 1.9, { tint: bt.map( ( c ) => c * 0.85 ), data: bd } );
	details( B, vi, o, { xf, xr, hw, beltF: 1.12, beltR: 1.3, bumperY: 0.55 } );
	interior( B, xc + 0.1, 1.25, 1.22, hw, vi );
	mirrors( B, 1.3, 1.3, hw - 0.04, o.tint, vi );
	for ( const s of [ - 1, 1 ] ) {

		wheel( B, wx, s * ( hw - 0.12 ), wr, 0.25, s, vi, o );
		wheel( B, - 1.45, s * ( hw - 0.12 ), wr, 0.25, s, vi, o );

	}

	if ( gun ) dshk( B, - 1.4, by + 0.03, vi );

}

// DShK 12.7 mm on a pedestal mount in the bed, with its shield
function dshk( B, x, y, vi ) {

	const g = [ LAYER.PAINT, vi, VZ.GUN, 0 ], t = [ 0.16, 0.17, 0.15 ];
	B.rod( 'veh', [ x, y, 0 ], [ x, y + 1.1, 0 ], 0.05, 0.04, { segs: 10, tint: t, data: g } );
	for ( let k = 0; k < 3; k ++ ) {

		const a = k / 3 * Math.PI * 2;
		B.rod( 'veh', [ x + Math.cos( a ) * 0.45, y, Math.sin( a ) * 0.45 ], [ x, y + 0.5, 0 ], 0.022, 0.022, { segs: 6, tint: t, data: g } );

	}

	const gy = y + 1.2;
	B.box( 'veh', x + 0.05, gy, 0, 0.6, 0.16, 0.14, { tint: t, data: g } );
	B.box( 'veh', x - 0.3, gy + 0.02, 0, 0.12, 0.1, 0.1, { tint: t, data: g } );
	B.rod( 'veh', [ x + 0.3, gy + 0.03, 0 ], [ x + 1.85, gy + 0.03, 0 ], 0.025, 0.022, { segs: 10, tint: t, data: g } );
	B.cyl( 'veh', x + 1.7, gy + 0.03, 0, 0.045, 0.045, 0.16, { rz: - Math.PI / 2, segs: 10, tint: t, data: g } );
	B.box( 'veh', x + 0.25, gy - 0.08, 0.18, 0.28, 0.22, 0.12, { tint: [ 0.25, 0.27, 0.2 ], data: g } );
	B.box( 'veh', x + 0.55, gy - 0.02, 0, 0.04, 0.5, 0.62, { rz: 0.12, tint: [ 0.22, 0.24, 0.2 ], data: g } );
	B.box( 'veh', x - 0.42, gy - 0.05, - 0.12, 0.05, 0.16, 0.05, { tint: t, data: g } );
	B.box( 'veh', x - 0.42, gy - 0.05, 0.12, 0.05, 0.16, 0.05, { tint: t, data: g } );

}

// Minibus / van (a Hyundai H-1 shape): 5.0 m, tall greenhouse all along
function van( B, vi, o ) {

	const L = 5.0, hw = 0.95, xf = L / 2, xr = - L / 2, wx = 1.75, wr = 0.33;
	const arch = ( x, yb ) => {

		let y = yb;
		for ( const c of [ wx, - 1.55 ] ) {

			const d = Math.abs( x - c );
			if ( d < wr + 0.08 ) y = Math.max( y, wr + 0.06 + Math.sqrt( Math.max( 0, ( wr + 0.08 ) ** 2 - d * d ) ) - 0.02 );

		}

		return y;

	};

	loft( B, 'veh', xr, xf, 64, ( x ) => {

		const top = track( [ [ xr, 1.85 ], [ xr + 0.08, 1.95 ], [ 1.25, 1.97 ], [ 1.95, 1.3 ], [ xf - 0.2, 1.08 ], [ xf, 0.92 ] ], x );
		return {
			yb: arch( x, track( [ [ xr, 0.42 ], [ xr + 0.25, 0.36 ], [ xf - 0.3, 0.36 ], [ xf, 0.45 ] ], x ) ),
			belt: Math.min( top, 1.12 ),
			top,
			hw,
			rw: hw - 0.1,
			glassTop: x > 1.3 && x < 1.92,
			glassSide: x > xr + 0.25 && x < 1.9 && [ - 1.2, - 0.1, 0.9, 1.85 ].every( ( p ) => Math.abs( x - p ) > 0.05 ),
			zone: x > 1.95 ? VZ.ENGINE : VZ.BODY,
		};

	}, { tint: o.tint, vi } );
	details( B, vi, o, { xf, xr, hw, beltF: 1.0, beltR: 1.15, bumperY: 0.45 } );
	interior( B, xr + 0.3, 1.6, 1.12, hw, vi );
	if ( vi % 2 === 0 && ! o.burnt ) {

		const rail = { tint: [ 0.2, 0.21, 0.22 ], data: [ LAYER.PAINT, vi, VZ.BODY, 0 ] };
		for ( const s of [ - 1, 1 ] ) B.box( 'veh', - 0.55, 2, s * 0.68, 3.12, 0.14, 0.065, rail );
		for ( let i = 0; i < 5; i ++ ) B.box( 'veh', - 1.95 + i * 0.7, 2.09, 0, 0.072, 0.052, 1.6, rail );

	}
	mirrors( B, 1.7, 1.25, hw - 0.02, o.tint, vi );
	for ( const s of [ - 1, 1 ] ) {

		wheel( B, wx, s * ( hw - 0.12 ), wr, 0.22, s, vi, o );
		wheel( B, - 1.55, s * ( hw - 0.12 ), wr, 0.22, s, vi, o );

	}

}

// Cab-over truck (a Hino / Isuzu shape) with a drop-side cargo body or the fuel tank: 7.2 / 8.2 m
function truck( B, vi, o, tank, platform = false ) {

	const L = tank ? 8.2 : 7.2, hw = 1.12, xf = L / 2, xr = - L / 2, wr = 0.5;
	const xc = xf - 1.75;
	const ct = o.tint;
	loft( B, 'veh', xc, xf, 32, ( x ) => {

		const top = track( [ [ xc, 2.75 ], [ xc + 0.1, 2.8 ], [ xf - 0.35, 2.78 ], [ xf - 0.12, 2.6 ], [ xf, 2.35 ] ], x );
		return {
			yb: 0.72, belt: Math.min( top, 1.75 ), top, hw, rw: hw - 0.1,
			glassTop: x > xf - 0.3 && x < xf - 0.05,
			glassSide: x > xc + 0.75 && x < xf - 0.15,
			zone: VZ.ENGINE,
		};

	}, { tint: ct, vi } );
	// chassis rails, fuel tank, battery box
	const ch = [ LAYER.RUST, vi, VZ.BODY, 0 ], cht = [ 0.25, 0.24, 0.23 ];
	for ( const s of [ - 1, 1 ] ) B.box( 'veh', ( xr + xc ) / 2, 0.82, s * 0.45, xc - xr, 0.22, 0.1, { tint: cht, data: ch } );
	B.cyl( 'veh', xc - 0.9, 0.8, - hw + 0.25, 0.25, 0.25, 0.9, { rz: Math.PI / 2, segs: 16, tint: [ 0.55, 0.55, 0.55 ], data: ch } );
	if ( platform ) {

		const metal = { tint: ct, data: [ LAYER.PAINT, vi, VZ.CARGO, 0 ] };
		const frame = { tint: cht, data: ch };
		B.box( 'veh', - 0.9, 1.11, 0, 5.4, 0.28, 2.32, metal );
		for ( const s of [ - 1, 1 ] ) {

			B.box( 'veh', - 1.5, 1.32, s * 1.12, 3.8, 0.2, 0.26, frame );
			for ( const x of [ - 2.8, 0.35 ] ) {

				B.box( 'veh', x, 0.62, s * 1.24, 0.24, 1.24, 0.24, metal );
				B.box( 'veh', x, 0.08, s * 1.24, 0.58, 0.16, 0.58, frame );

			}

		}
		if ( ! o.burnt ) {

			B.box( 'veh', - 2.45, 2.23, 0, 0.62, 2.0, 1.6, frame );
			B.pushAt( - 1, 3.16, 0, 0, 0, - 0.39 );
			B.box( 'veh', 0, - 0.95, 0, 4.88, 0.17, 2.04, metal );
			for ( const z of [ - 0.51, 0.51 ] ) for ( const y of [ - 0.43, 0.49 ] ) {

				const tube = ( x, length, r, tint ) => B.cyl( 'veh', x, y, z, r, r, length, { ...metal, tint, rz: Math.PI / 2, segs: 16 } );
				tube( 2.35, 5.44, 0.44, [ 0.36, 0.38, 0.24 ] );
				tube( - 3.06, 0.12, 0.47, cht );
				tube( - 2.67, 0.15, 0.451, [ 0.92, 0.68, 0.23 ] );
				for ( const x of [ - 1.8, 1.65 ] ) tube( x, 0.16, 0.46, cht );

			}
			B.pop();

		}

	} else if ( tank ) {

		// elliptical tank with walkway, ladder and the delivery hoses
		const tl = xc - xr - 0.4;
		B.pushAt( ( xr + xc ) / 2 - 0.1, 1.95, 0, 0, 0, - Math.PI / 2 );
		B.part( 'veh', lathePart( [ [ 0.001, - tl / 2 ], [ 0.8, - tl / 2 ], [ 1.0, - tl / 2 + 0.12 ], [ 1.05, - tl / 2 + 0.35 ], [ 1.05, tl / 2 - 0.35 ], [ 1.0, tl / 2 - 0.12 ], [ 0.8, tl / 2 ], [ 0.001, tl / 2 ] ], 28 ), 0, 0, 0, { tint: [ 0.82, 0.8, 0.76 ], data: [ LAYER.PAINT, vi, VZ.CARGO, 0 ] } );
		B.pop();
		B.box( 'veh', ( xr + xc ) / 2, 3.03, 0, tl * 0.8, 0.04, 0.5, { tint: [ 0.4, 0.4, 0.4 ], data: ch } );
		for ( let k = 0; k < 3; k ++ ) B.cyl( 'veh', xr + 1.2 + k * tl * 0.3, 2.98, 0, 0.25, 0.25, 0.1, { segs: 14, tint: [ 0.6, 0.6, 0.58 ], data: [ LAYER.PAINT, vi, VZ.CARGO, 0 ] } );
		B.box( 'veh', xr + 0.25, 1.2, - 0.6, 0.3, 0.5, 0.4, { tint: [ 0.3, 0.3, 0.3 ], data: ch } );

	} else {

		const cd = [ LAYER.RUST, vi, VZ.CARGO, 0 ], cct = [ 0.48, 0.42, 0.33 ];
		B.box( 'veh', ( xr + xc ) / 2 - 0.05, 1.0, 0, xc - xr - 0.15, 0.1, hw * 2, { tint: cct, data: cd } );
		for ( const s of [ - 1, 1 ] ) B.box( 'veh', ( xr + xc ) / 2 - 0.05, 1.5, s * ( hw - 0.03 ), xc - xr - 0.15, 0.9, 0.05, { tint: cct, data: cd } );
		B.box( 'veh', xr + 0.03, 1.5, 0, 0.05, 0.9, hw * 2, { tint: cct, data: cd } );
		B.box( 'veh', xc - 0.15, 1.75, 0, 0.06, 1.4, hw * 2, { tint: cct, data: cd } );
		// a tarp over part of the load
		B.box( 'veh', ( xr + xc ) / 2 - 0.6, 1.4, 0, ( xc - xr ) * 0.5, 0.6, hw * 1.8, { tint: [ 0.38, 0.4, 0.3 ], data: [ LAYER.FABRIC, vi, VZ.CARGO, 0 ] } );

	}

	details( B, vi, o, { xf, xr, hw, beltF: 1.25, beltR: 1.15, bumperY: 0.62 } );
	interior( B, xc + 0.2, xf - 0.25, 1.75, hw, vi );
	mirrors( B, xf - 0.3, 2.0, hw + 0.05, ct, vi );
	const axles = tank ? [ xf - 0.75, xr + 1.6, xr + 0.6 ] : [ xf - 0.75, xr + 1.3 ];
	for ( const ax of axles ) for ( const s of [ - 1, 1 ] ) wheel( B, ax, s * ( hw - 0.18 ), wr, 0.28, s, vi, { ...o, rimTint: [ 0.7, 0.62, 0.2 ] } );

}

export const VEHICLE_KINDS = {
	sedan: { len: 4.45, build: sedan },
	pickup: { len: 5.2, build: ( B, vi, o ) => pickup( B, vi, o, false ) },
	technical: { len: 5.2, build: ( B, vi, o ) => pickup( B, vi, o, true ) },
	van: { len: 5.0, build: van },
	truck: { len: 7.2, build: ( B, vi, o ) => truck( B, vi, o, false ) },
	platform: { len: 7.2, build: ( B, vi, o ) => truck( B, vi, o, false, true ) },
	bowser: { len: 8.2, build: ( B, vi, o ) => truck( B, vi, o, true ) },
};

export const PAINT = {
	sedan: [ [ 0.85, 0.85, 0.83 ], [ 0.7, 0.71, 0.72 ], [ 0.1, 0.1, 0.11 ], [ 0.45, 0.08, 0.07 ], [ 0.16, 0.22, 0.38 ], [ 0.82, 0.74, 0.58 ], [ 0.9, 0.45, 0.1 ] ],
	pickup: [ [ 0.86, 0.86, 0.84 ], [ 0.66, 0.67, 0.68 ], [ 0.62, 0.55, 0.42 ], [ 0.2, 0.22, 0.2 ] ],
	technical: [ [ 0.62, 0.55, 0.42 ], [ 0.86, 0.85, 0.82 ], [ 0.32, 0.33, 0.27 ] ],
	van: [ [ 0.88, 0.88, 0.86 ], [ 0.7, 0.71, 0.72 ], [ 0.25, 0.32, 0.45 ] ],
	truck: [ [ 0.88, 0.88, 0.86 ], [ 0.3, 0.42, 0.62 ], [ 0.7, 0.18, 0.14 ] ],
	platform: [ [ 0.32, 0.34, 0.22 ] ],
	bowser: [ [ 0.88, 0.88, 0.86 ], [ 0.8, 0.62, 0.2 ] ],
};

// geometry of one vehicle; vi: its index in the state buffer.
// wreck: null (intact) | 'crumple' (near miss: roof caved, panels dented, down on the rims) |
// 'shatter' (direct hit: the upper body torn into panel fragments scattered around the crushed chassis)
// rolling: the wreck is still moving (nothing fallen off it lies beside it yet)
export function buildVehicleGeometry( kind, vi, { tint, burnt = false, wreck = null, seed = 1, away = null, rolling = false } ) {

	const B = new Builder();
	const real = scannedFor( kind, vi );
	if ( real ) {

		scannedBody( B, real, vi );
		const bed = BED[ real.name ];
		if ( kind === 'technical' && bed ) dshk( B, bed.x, bed.y, vi );

	} else VEHICLE_KINDS[ kind ].build( B, vi, { tint, burnt: burnt || !! wreck } );
	const batch = B.batches.veh;
	if ( wreck ) deform( batch, wreck, seed, away, rolling );
	return batch.build();

}

// a small seeded random
const rng = ( seed ) => {

	let a = ( seed * 2654435761 ) >>> 0;
	return () => {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = Math.imul( a ^ ( a >>> 15 ), a | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

};

// smooth value noise in 3D from a seeded lattice (for the dents)
function dentNoise( x, y, z, seed ) {

	const h = ( i, j, k ) => {

		const n = Math.sin( i * 127.1 + j * 311.7 + k * 74.7 + seed * 13.3 ) * 43758.5453;
		return n - Math.floor( n );

	};

	const i = Math.floor( x ), j = Math.floor( y ), k = Math.floor( z );
	const fx = x - i, fy = y - j, fz = z - k;
	const u = fx * fx * ( 3 - 2 * fx ), v = fy * fy * ( 3 - 2 * fy ), w = fz * fz * ( 3 - 2 * fz );
	const l = ( a, b, t ) => a + ( b - a ) * t;
	return l( l( l( h( i, j, k ), h( i + 1, j, k ), u ), l( h( i, j + 1, k ), h( i + 1, j + 1, k ), u ), v ),
		l( l( h( i, j, k + 1 ), h( i + 1, j, k + 1 ), u ), l( h( i, j + 1, k + 1 ), h( i + 1, j + 1, k + 1 ), u ), v ), w );

}

// away: { x, z } direction (local frame) from the blast to the vehicle: fragments fly that way
function deform( batch, mode, seed, away, rolling = false ) {

	const P = batch.pos, N = batch.nrm, I = batch.idx;
	const r = rng( seed );
	const nv = P.length / 3;
	let ymax = 0;
	for ( let i = 0; i < nv; i ++ ) ymax = Math.max( ymax, P[ i * 3 + 1 ] );
	const sink = 0.14 + r() * 0.08, listX = ( r() - 0.5 ) * 0.08, listZ = ( r() - 0.5 ) * 0.1;
	const crush = mode === 'shatter' ? 0.55 : 0.28;
	for ( let i = 0; i < nv; i ++ ) {

		let x = P[ i * 3 ], y = P[ i * 3 + 1 ], z = P[ i * 3 + 2 ];
		const h = Math.max( 0, y - 0.7 ) / Math.max( 0.1, ymax - 0.7 );
		// roof and upper body pushed down (more toward the middle), dents everywhere
		const cave = crush * h * h * ( 0.6 + 0.8 * dentNoise( x * 0.9, 0, z * 0.9, seed ) ) * ( ymax - 0.7 );
		const d = ( dentNoise( x * 2.3, y * 2.3, z * 2.3, seed + 3 ) - 0.5 ) * 0.12;
		y -= cave;
		x += N[ i * 3 ] * d; y += N[ i * 3 + 1 ] * d; z += N[ i * 3 + 2 ] * d;
		// down on the rims, listing
		y = y - sink + x * listX + z * listZ;
		P[ i * 3 ] = x; P[ i * 3 + 1 ] = Math.max( 0.02, y ); P[ i * 3 + 2 ] = z;

	}

	if ( mode !== 'shatter' ) return;
	// tear the upper body into panels: triangles above the waistline grouped by 0.7 m cells, each
	// cell thrown away from the blast and laid down on the ground
	const keep = [], pieces = new Map();
	for ( let t = 0; t < I.length; t += 3 ) {

		const a = I[ t ], b = I[ t + 1 ], c = I[ t + 2 ];
		const cy = ( P[ a * 3 + 1 ] + P[ b * 3 + 1 ] + P[ c * 3 + 1 ] ) / 3;
		if ( cy < 0.62 || r() < 0.08 ) {

			keep.push( a, b, c );
			continue;

		}

		const cx = ( P[ a * 3 ] + P[ b * 3 ] + P[ c * 3 ] ) / 3, cz = ( P[ a * 3 + 2 ] + P[ b * 3 + 2 ] + P[ c * 3 + 2 ] ) / 3;
		const k = Math.floor( cx / 0.7 ) + ',' + Math.floor( cz / 0.7 ) + ',' + Math.floor( cy / 0.6 );
		if ( ! pieces.has( k ) ) pieces.set( k, [] );
		pieces.get( k ).push( a, b, c );

	}

	const ax = away ? away.x : 1, az = away ? away.z : 0;
	const out = [];
	const bent = new Set();
	for ( const tris of pieces.values() ) {

		// burnt through: the panel is gone (the open frame of a burnt-out car)
		const q = r();
		if ( q < 0.32 ) continue;
		// bent: pushed outward, buckled, still attached
		if ( q < 0.92 ) {

			let nx = 0, ny = 0, nz = 0;
			for ( const v of tris ) {

				nx += N[ v * 3 ]; ny += N[ v * 3 + 1 ]; nz += N[ v * 3 + 2 ];

			}

			const l = Math.hypot( nx, ny, nz ) || 1;
			const push = 0.04 + r() * 0.22;
			for ( const v of tris ) {

				if ( bent.has( v ) ) continue;
				bent.add( v );
				const w = 0.5 + 0.5 * dentNoise( P[ v * 3 ] * 3, P[ v * 3 + 1 ] * 3, P[ v * 3 + 2 ] * 3, seed + 9 );
				P[ v * 3 ] += nx / l * push * w;
				P[ v * 3 + 1 ] += ( ny / l * push - 0.08 ) * w;
				P[ v * 3 + 2 ] += nz / l * push * w;

			}

			keep.push( ...tris );
			continue;

		}

		// fallen off (a door, the bonnet), lying close by; left behind on the road by a rolling wreck
		if ( rolling ) continue;
		const dist = 1.2 + r() * 2.5;
		const ang = Math.atan2( az, ax ) + ( r() - 0.5 ) * 2.4;
		const ox = Math.cos( ang ) * dist, oz = Math.sin( ang ) * dist;
		const yaw = r() * 6.283, tilt = ( r() - 0.5 ) * 0.5;
		const cyw = Math.cos( yaw ), syw = Math.sin( yaw );
		// the piece's own centre and lowest point after the turn, to lay it on the ground
		let mx = 0, my = 1e9, mz = 0;
		for ( const v of tris ) {

			mx += P[ v * 3 ] / tris.length;
			mz += P[ v * 3 + 2 ] / tris.length;

		}

		const tr = ( v ) => {

			const x = P[ v * 3 ] - mx, y = P[ v * 3 + 1 ], z = P[ v * 3 + 2 ] - mz;
			// flatten toward the ground: panels lie, they don't stand
			const yy = y * 0.25 + tilt * x;
			return [ x * cyw - z * syw + mx + ox, yy, x * syw + z * cyw + mz + oz ];

		};

		for ( const v of tris ) my = Math.min( my, tr( v )[ 1 ] );
		for ( const v of tris ) {

			const p = tr( v );
			const nx = N[ v * 3 ], ny = N[ v * 3 + 1 ], nz = N[ v * 3 + 2 ];
			out.push( { p: [ p[ 0 ], p[ 1 ] - my + 0.03, p[ 2 ] ], n: [ nx * cyw - nz * syw, Math.abs( ny ) * 0.3 + 0.7, nx * syw + nz * cyw ], src: v } );

		}

	}

	// rebuild the index: the kept triangles, then the thrown panels as their own vertices
	batch.idx = keep;
	for ( const o of out ) {

		const v = o.src;
		batch.pos.push( ...o.p );
		const l = Math.hypot( ...o.n ) || 1;
		batch.nrm.push( o.n[ 0 ] / l, o.n[ 1 ] / l, o.n[ 2 ] / l );
		batch.uv.push( batch.uv[ v * 2 ], batch.uv[ v * 2 + 1 ] );
		batch.tint.push( batch.tint[ v * 3 ], batch.tint[ v * 3 + 1 ], batch.tint[ v * 3 + 2 ] );
		batch.data.push( batch.data[ v * 4 ], batch.data[ v * 4 + 1 ], batch.data[ v * 4 + 2 ], batch.data[ v * 4 + 3 ] );
		batch.idx.push( batch.vcount ++ );

	}

}

export { Part };
