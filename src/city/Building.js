import { Part } from './GeoBuilder.js';
import { LAYER, WINDOW } from './CityMaterial.js';

// A Mosul house / apartment block, generated into a GeoBuilder: batch 'city' (cityMaterial) and batch
// 'window' (windowMaterial).
//
// Building frame: footprint x in [ 0, w ], z in [ -d, 0 ], ground at y = 0; the front facade is at z = 0
// facing +z. The caller places it with B.pushAt( x, y, z, ry ).
//
// Facades are built cell by cell (one cell per window column and floor: the wall below the sill, the
// lintel above, the piers either side, then the recessed frame, sill and the glazing with its room
// behind), so cells can be removed: shell holes (a burnt cavity is built behind them) and a collapsed
// corner (the upper floors of one corner are gone, the cut walls and slab stubs show). Hidden box faces
// are skipped except where a removed neighbour exposes them.
//
// spec (see makeBuildingSpec): w, d, floors, fh (floor height), fh0 (ground floor), layer, tint, seed,
// grime, damage, sides [ front, right, back, left ] each 'street' | 'plain' | 'blank' | 'none', shops,
// balconies (probability per column), collapse { w, d, keep } (front-right corner), holes [ { side, f, i } ],
// detail (0 far / background, 1 full)

const T = 0.3; // wall thickness
const RECESS = 0.18; // window plane behind the facade
// box face skip bits (GeoBuilder.boxPart): +x, -x, +y, -y, +z, -z
const PX = 1, NX = 2, PY = 4, NY = 8, PZ = 16, NZ = 32;

const CURTAINS = [ [ 0.55, 0.42, 0.3 ], [ 0.42, 0.45, 0.4 ], [ 0.6, 0.58, 0.52 ], [ 0.4, 0.2, 0.18 ], [ 0.3, 0.35, 0.45 ], [ 0.62, 0.5, 0.36 ] ];
const FRAME_TINTS = [ [ 0.75, 0.75, 0.72 ], [ 0.62, 0.64, 0.64 ], [ 0.3, 0.22, 0.16 ], [ 0.2, 0.2, 0.2 ], [ 0.55, 0.5, 0.42 ] ];
const SHUTTER_TINTS = [ [ 0.35, 0.42, 0.45 ], [ 0.5, 0.5, 0.48 ], [ 0.28, 0.38, 0.3 ], [ 0.55, 0.45, 0.3 ], [ 0.42, 0.3, 0.25 ], [ 0.65, 0.65, 0.62 ] ];
const SIGN_TINTS = [ [ 0.65, 0.12, 0.1 ], [ 0.1, 0.3, 0.55 ], [ 0.12, 0.42, 0.22 ], [ 0.8, 0.65, 0.15 ], [ 0.85, 0.85, 0.82 ], [ 0.2, 0.2, 0.22 ] ];
const TANK_TINTS = [ [ 0.85, 0.85, 0.82 ], [ 0.12, 0.12, 0.12 ], [ 0.25, 0.4, 0.6 ], [ 0.75, 0.68, 0.5 ] ];

const pick = ( rand, a ) => a[ Math.floor( rand() * a.length ) % a.length ];

// window quad in the local xy plane facing +z; uv (0, 0) bottom left
const _quads = new Map();
function quadPart( w, h ) {

	const k = w.toFixed( 3 ) + ',' + h.toFixed( 3 );
	let p = _quads.get( k );
	if ( ! p ) {

		const x = w / 2, y = h / 2;
		p = new Part( [ - x, - y, 0, x, - y, 0, x, y, 0, - x, y, 0 ], [ 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1 ], [ 0, 0, 1, 0, 1, 1, 0, 1 ], [ 0, 1, 2, 0, 2, 3 ] );
		_quads.set( k, p );

	}

	return p;

}

export class BuildingBuilder {

	constructor( B ) {

		this.B = B;

	}

	// axis-aligned box between corners (in the current frame)
	box( x0, x1, y0, y1, z0, z1, data, tint, skip = 0 ) {

		if ( x1 - x0 < 1e-3 || y1 - y0 < 1e-3 || z1 - z0 < 1e-3 ) return;
		this.B.box( 'city', ( x0 + x1 ) / 2, ( y0 + y1 ) / 2, ( z0 + z1 ) / 2, x1 - x0, y1 - y0, z1 - z0, { tint, data, skip } );

	}

	build( spec, rand ) {

		const { B } = this;
		const S = spec;
		const H = S.fh0 + ( S.floors - 1 ) * S.fh;
		this.S = S;
		this.rand = rand;
		this.H = H;
		this.wall = [ S.layer, S.seed, S.grime, S.damage ];
		this.trim = [ S.trimLayer, S.seed + 0.5, S.grime * 0.8, S.damage ];
		this.frameTint = pick( rand, FRAME_TINTS );
		const C = S.collapse;
		const out = { height: H, rubble: [] };

		// the four facades: frame origin, yaw, length, built range along it
		const faces = [
			{ side: 0, x: 0, z: 0, ry: 0, len: S.w, x0: 0, x1: S.w },
			{ side: 1, x: S.w, z: 0, ry: Math.PI / 2, len: S.d, x0: T, x1: S.d - T },
			{ side: 2, x: S.w, z: - S.d, ry: Math.PI, len: S.w, x0: 0, x1: S.w },
			{ side: 3, x: 0, z: - S.d, ry: - Math.PI / 2, len: S.d, x0: T, x1: S.d - T },
		];
		for ( const f of faces ) {

			const kind = S.sides[ f.side ];
			if ( kind === 'none' ) continue;
			// cells removed by the collapsed corner (front: the right end; right side: the front end)
			let cut = null;
			if ( C && f.side === 0 ) cut = ( x0, x1, floor ) => floor >= C.keep && x1 > S.w - C.w + 0.01;
			if ( C && f.side === 1 ) cut = ( x0, x1, floor ) => floor >= C.keep && x0 < C.d - 0.01;
			const holes = S.holes.filter( ( h ) => h.side === f.side );
			B.pushAt( f.x, 0, f.z, f.ry );
			this.facade( f, kind, cut, holes, out );
			B.pop();

		}

		this.roof( out );
		if ( C ) this.collapsedCorner( out );
		return out;

	}

	// ---------------------------------------------------------------- facade

	facade( F, kind, cut, holes, out ) {

		const { S, rand } = this;
		const wall = this.wall;
		const detail = S.detail;
		const windows = kind === 'street' || kind === 'plain';
		const fh = S.fh, fh0 = S.fh0;
		const yOf = ( f ) => f === 0 ? 0 : fh0 + ( f - 1 ) * fh;
		const hOf = ( f ) => f === 0 ? fh0 : fh;

		// window columns
		const spacing = S.spacing;
		const n = windows ? Math.max( 0, Math.floor( ( F.len - 1.6 ) / spacing ) ) : 0;
		const margin = ( F.len - n * spacing ) / 2;
		const ww = S.winW, wh = S.winH;
		const sill = 0.95;
		const shops = kind === 'street' && F.side === 0 && S.shops;
		const balconyCol = [];
		for ( let i = 0; i < n; i ++ ) balconyCol.push( kind === 'street' && rand() < S.balconies );

		const removed = ( f, i ) => {

			if ( f < 0 || f >= S.floors ) return false;
			if ( holes.some( ( h ) => h.f === f && h.i === i ) ) return true;
			if ( cut ) {

				const x0 = i < 0 ? F.x0 : i >= n ? margin + n * spacing : margin + i * spacing;
				const x1 = i < 0 ? margin : i >= n ? F.x1 : x0 + spacing;
				return cut( x0, x1, f );

			}

			return false;

		};

		// margins (solid strips at both ends), per floor so they can be cut
		for ( let f = 0; f < S.floors; f ++ ) {

			const y0 = yOf( f ), y1 = y0 + hOf( f );
			if ( shops && f === 0 ) continue;
			if ( ! removed( f, - 1 ) ) this.box( F.x0, margin, y0, y1, - T, 0, wall, S.tint, NZ | ( removed( f, 0 ) ? 0 : PX ) | ( removed( f + 1, - 1 ) ? 0 : PY ) | ( removed( f - 1, - 1 ) || f === 0 ? 0 : NY ) );
			if ( ! removed( f, n ) ) this.box( margin + n * spacing, F.x1, y0, y1, - T, 0, wall, S.tint, NZ | ( removed( f, n - 1 ) ? 0 : NX ) | ( removed( f + 1, n ) ? 0 : PY ) | ( removed( f - 1, n ) || f === 0 ? 0 : NY ) );

		}

		if ( n === 0 ) {

			// blank wall
			for ( let f = 0; f < S.floors; f ++ ) {

				const y0 = yOf( f );
				if ( ! removed( f, 0 ) ) this.box( margin, margin, y0, y0 + hOf( f ), - T, 0, wall, S.tint, NZ );

			}

		}

		if ( shops ) this.shopFront( F, margin, n * spacing, out );

		for ( let f = shops ? 1 : 0; f < S.floors; f ++ ) {

			const y0 = yOf( f ), h = hOf( f );
			for ( let i = 0; i < n; i ++ ) {

				if ( removed( f, i ) ) continue;
				const cx = margin + ( i + 0.5 ) * spacing;
				const cl = cx - spacing / 2, cr = cx + spacing / 2;
				const balcony = balconyCol[ i ] && f >= 1;
				const door = balcony || ( f === 0 && i === Math.floor( n / 2 ) && kind === 'street' );
				const wW = door ? Math.min( ww, 1.1 ) : ww;
				const ySill = y0 + ( door ? 0.02 : sill );
				const yTop = door ? y0 + 2.25 : ySill + wh;
				const wl = cx - wW / 2, wr = cx + wW / 2;
				// neighbours removed -> their side of this cell is exposed
				const L = removed( f, i - 1 ), R = removed( f, i + 1 ), U = removed( f + 1, i ), D = f > 0 && removed( f - 1, i );
				this.box( cl, cr, y0, ySill, - T, 0, wall, S.tint, NZ | ( L ? 0 : NX ) | ( R ? 0 : PX ) | ( D || f === 0 ? 0 : NY ) );
				this.box( cl, cr, yTop, y0 + h, - T, 0, wall, S.tint, NZ | ( L ? 0 : NX ) | ( R ? 0 : PX ) | ( U ? 0 : PY ) );
				this.box( cl, wl, ySill, yTop, - T, 0, wall, S.tint, NZ | PY | NY | ( L ? 0 : NX ) );
				this.box( wr, cr, ySill, yTop, - T, 0, wall, S.tint, NZ | PY | NY | ( R ? 0 : PX ) );
				this.windowUnit( cx, ySill, wW, yTop - ySill, f, door, detail );
				if ( balcony ) this.balcony( cl, cr, y0, rand );
				else if ( detail && f >= 1 && rand() < 0.12 ) this.acUnit( cx + ( rand() < 0.5 ? - 1 : 1 ) * ( wW / 2 + 0.55 ), ySill - 0.25 );

			}

			// floor band
			if ( detail && f >= 1 && S.bands ) this.box( F.x0, F.x1, y0 - 0.08, y0 + 0.08, 0, 0.05, this.trim, S.trimTint, NZ );

		}

		// holes: the burnt cavity behind
		for ( const hl of holes ) {

			if ( hl.f >= S.floors || hl.i >= n ) continue;
			const cx = margin + ( hl.i + 0.5 ) * spacing;
			this.cavity( cx - spacing / 2, cx + spacing / 2, yOf( hl.f ), yOf( hl.f ) + hOf( hl.f ) );
			out.rubble.push( { face: F, x: cx, r: 1.6 + rand(), h: 0.7 + rand() * 0.6 } );

		}

		// plinth along street fronts
		if ( kind === 'street' && ! shops ) this.box( F.x0, F.x1, 0, 0.55, 0, 0.04, [ LAYER.CONCRETE, S.seed, S.grime, S.damage ], [ 0.55, 0.53, 0.5 ], NZ );

	}

	windowUnit( cx, y, w, h, floor, door, detail ) {

		const { S, rand, B } = this;
		const z = - RECESS;
		const fd = [ LAYER.PAINT, S.seed + floor * 0.1, S.grime, S.damage * 0.5 ];
		const ft = this.frameTint;
		const r = rand();
		let state = WINDOW.GLASS;
		const dmg = S.damage;
		if ( r < dmg * 0.25 ) state = WINDOW.BURNT;
		else if ( r < 0.12 + dmg * 0.55 ) state = WINDOW.BROKEN;
		else if ( r < 0.2 + dmg * 0.6 ) state = WINDOW.DARK;
		else if ( rand() < 0.06 ) state = WINDOW.LIT;

		// glazing (the room behind is in the window material)
		B.part( 'window', quadPart( w - 0.08, h - 0.08 ), cx, y + h / 2, z - 0.025, { tint: pick( rand, CURTAINS ), data: [ S.seed * 13.1 + cx * 7.3 + y * 3.1, state, w - 0.08, h - 0.08 ] } );
		if ( ! detail ) return;
		// frame: outer bars, a mullion on wide windows; burnt windows lost theirs
		if ( state !== WINDOW.BURNT ) {

			const b = 0.06;
			this.box( cx - w / 2, cx - w / 2 + b, y, y + h, z - 0.05, z, fd, ft, NZ | PY | NY | NX );
			this.box( cx + w / 2 - b, cx + w / 2, y, y + h, z - 0.05, z, fd, ft, NZ | PY | NY | PX );
			this.box( cx - w / 2 + b, cx + w / 2 - b, y + h - b, y + h, z - 0.05, z, fd, ft, NZ | PX | NX | PY );
			this.box( cx - w / 2 + b, cx + w / 2 - b, y, y + b, z - 0.05, z, fd, ft, NZ | PX | NX | NY );
			if ( w > 1.0 && ! door ) this.box( cx - 0.025, cx + 0.025, y + b, y + h - b, z - 0.045, z - 0.005, fd, ft, NZ | PY | NY );
			if ( ! door ) this.box( cx - w / 2 + b, cx + w / 2 - b, y + h * 0.72 - 0.025, y + h * 0.72 + 0.025, z - 0.045, z - 0.005, fd, ft, NZ | PX | NX );

		}

		// sill
		if ( ! door ) this.box( cx - w / 2 - 0.08, cx + w / 2 + 0.08, y - 0.05, y + 0.012, - T + 0.05, 0.06, this.trim, S.trimTint, NZ );
		// iron grille on low windows
		if ( floor <= 1 && ! door && rand() < 0.55 ) {

			const gd = [ LAYER.PAINT, S.seed + 3, 0.6, S.damage ], gt = [ 0.12, 0.12, 0.11 ];
			const nb = Math.max( 3, Math.round( w / 0.14 ) );
			for ( let k = 1; k < nb; k ++ ) {

				const x = cx - w / 2 + ( w * k ) / nb;
				this.box( x - 0.01, x + 0.01, y + 0.02, y + h - 0.02, - 0.06, - 0.04, gd, gt, NY | PY );

			}

			for ( const yy of [ y + 0.08, y + h * 0.5, y + h - 0.08 ] ) this.box( cx - w / 2, cx + w / 2, yy - 0.015, yy + 0.015, - 0.07, - 0.03, gd, gt, 0 );

		}

	}

	balcony( cl, cr, y0, rand ) {

		const { S } = this;
		const x0 = cl + 0.15, x1 = cr - 0.15, depth = 1.15;
		const wall = this.wall;
		// slab, then a solid parapet (sometimes shot away in part)
		this.box( x0, x1, y0 - 0.2, y0 + 0.02, 0, depth, this.trim, S.trimTint, NZ );
		const broken = rand() < S.damage * 0.4;
		const hp = 1.0;
		if ( broken ) {

			const gap0 = x0 + ( x1 - x0 ) * ( 0.2 + rand() * 0.3 ), gap1 = gap0 + 0.6 + rand() * 0.8;
			this.box( x0, Math.min( gap0, x1 ), y0 + 0.02, y0 + hp, depth - 0.12, depth, wall, S.tint, 0 );
			if ( gap1 < x1 ) this.box( gap1, x1, y0 + 0.02, y0 + hp * ( 0.4 + rand() * 0.6 ), depth - 0.12, depth, wall, S.tint, 0 );

		} else {

			this.box( x0, x1, y0 + 0.02, y0 + hp, depth - 0.12, depth, wall, S.tint, NY );

		}

		this.box( x0, x0 + 0.12, y0 + 0.02, y0 + hp, 0, depth - 0.12, wall, S.tint, NY | NZ );
		this.box( x1 - 0.12, x1, y0 + 0.02, y0 + hp, 0, depth - 0.12, wall, S.tint, NY | NZ );
		// coping
		this.box( x0 - 0.02, x1 + 0.02, y0 + hp, y0 + hp + 0.06, depth - 0.14, depth + 0.02, this.trim, S.trimTint, NY );

	}

	acUnit( x, y ) {

		const { S } = this;
		const d = [ LAYER.PAINT, S.seed + x, 0.8, S.damage * 0.6 ];
		this.box( x - 0.42, x + 0.42, y - 0.62, y, 0.05, 0.38, d, [ 0.72, 0.72, 0.68 ], NZ );
		this.box( x - 0.38, x - 0.34, y - 0.7, y - 0.62, 0.05, 0.32, d, [ 0.3, 0.3, 0.3 ], 0 );
		this.box( x + 0.34, x + 0.38, y - 0.7, y - 0.62, 0.05, 0.32, d, [ 0.3, 0.3, 0.3 ], 0 );

	}

	shopFront( F, x0, len, out ) {

		const { S, rand, B } = this;
		const wall = this.wall;
		const h = S.fh0;
		const open = 2.9;
		const nb = Math.max( 1, Math.round( len / 3.8 ) );
		const bw = len / nb;
		const pier = 0.45;
		for ( let k = 0; k < nb; k ++ ) {

			const bx0 = x0 + k * bw, bx1 = bx0 + bw;
			const ox0 = bx0 + pier / 2, ox1 = bx1 - pier / 2;
			this.box( bx0, ox0, 0, open, - T, 0, wall, S.tint, NZ | PY | NY );
			this.box( ox1, bx1, 0, open, - T, 0, wall, S.tint, NZ | PY | NY );
			this.box( bx0, bx1, open, h, - T, 0, wall, S.tint, NZ );
			// the shop behind, then the shutter rolled down part way (or all the way)
			const ow = ox1 - ox0;
			const down = rand() < 0.45 ? 1 : rand() * 0.9;
			const sh = open * down;
			const r = rand();
			const state = r < S.damage * 0.4 ? WINDOW.BURNT : WINDOW.DARK;
			if ( state === WINDOW.DARK && open - sh > 2.1 ) out.entrance = ( ox0 + ox1 ) / 2;
			if ( sh < open - 0.05 ) B.part( 'window', quadPart( ow, open ), ( ox0 + ox1 ) / 2, open / 2, - 0.32, { tint: pick( rand, CURTAINS ), data: [ S.seed * 7.7 + k * 3.3, state, ow, open ] } );
			const st = pick( rand, SHUTTER_TINTS );
			if ( sh > 0.02 ) this.box( ox0, ox1, open - sh, open, - 0.14, - 0.1, [ LAYER.RUST, S.seed + k, 0.7, S.damage ], st, NZ );
			this.box( ox0, ox1, open - 0.02, open + 0.3, - 0.16, 0.06, [ LAYER.RUST, S.seed + k + 0.3, 0.7, S.damage ], st, NZ );
			// sign board
			if ( rand() < 0.8 && S.detail ) this.box( bx0 + 0.1, bx1 - 0.1, open + 0.35, Math.min( h - 0.05, open + 1.05 ), 0, 0.08, [ LAYER.PAINT, S.seed + k * 1.7, 0.6, S.damage ], pick( rand, SIGN_TINTS ), NZ );

		}

		// the floor of the shops, a step above the sidewalk
		this.box( x0, x0 + len, - 0.2, 0.02, - 4, - T, [ LAYER.CONCRETE, S.seed, 0.6, S.damage ], [ 0.45, 0.43, 0.4 ], NY );

	}

	// a burnt room behind a shell hole
	cavity( x0, x1, y0, y1 ) {

		const { S, rand } = this;
		const D = [ LAYER.REBAR, S.seed + 9, 1, 1 ];
		const C = [ LAYER.CONCRETE, S.seed + 9.5, 1, 1 ];
		const t = [ 0.8, 0.78, 0.74 ];
		const depth = 3.2;
		this.box( x0 - 0.5, x1 + 0.5, y0 - 0.25, y0, - T - depth, - T, C, t, 0 );
		this.box( x0 - 0.5, x1 + 0.5, y1 - 0.25, y1, - T - depth, - T, D, t, 0 );
		this.box( x0 - 0.5, x1 + 0.5, y0, y1 - 0.25, - T - depth - 0.2, - T - depth, D, t, 0 );
		this.box( x0 - 0.7, x0 - 0.5, y0, y1 - 0.25, - T - depth, - T, D, t, 0 );
		this.box( x1 + 0.5, x1 + 0.7, y0, y1 - 0.25, - T - depth, - T, D, t, 0 );
		// debris on the floor, rebar hanging from the slab edge
		for ( let k = 0; k < 10; k ++ ) {

			const s = 0.15 + rand() * 0.45;
			this.B.box( 'city', x0 + rand() * ( x1 - x0 ), y0 + s * 0.35, - T - rand() * depth, s, s * 0.6, s * 0.9, { ry: rand() * 3, rx: rand() * 0.6, tint: t, data: [ pick( rand, [ LAYER.RUBBLE, LAYER.CONCRETE, LAYER.REBAR ] ), S.seed + k, 1, 1 ] } );

		}

		for ( let k = 0; k < 5; k ++ ) {

			const x = x0 + rand() * ( x1 - x0 );
			this.B.rod( 'city', [ x, y1 - 0.25, - 0.05 ], [ x + ( rand() - 0.5 ) * 0.4, y1 - 0.25 - 0.4 - rand() * 0.8, 0.1 + rand() * 0.3 ], 0.008, 0.008, { tint: [ 0.5, 0.4, 0.35 ], data: [ LAYER.RUST, S.seed, 1, 1 ], segs: 4 } );

		}

	}

	// ---------------------------------------------------------------- roof

	roof( out ) {

		const { S, rand, B } = this;
		const H = this.H;
		const C = S.collapse;
		const rd = [ LAYER.CONCRETE, S.seed + 2, S.grime, S.damage ];
		const rt = S.roofTint || [ 0.62, 0.6, 0.56 ]; // spec.roofTint: the city's roofs (OsmCity look)
		const pw = 0.2, ph = 0.9;
		// roof slab (an L when the corner is gone)
		if ( C ) {

			this.box( 0, S.w - C.w, H - 0.25, H, - S.d, 0, rd, rt, NY );
			this.box( S.w - C.w, S.w, H - 0.25, H, - S.d, - C.d, rd, rt, NY );

		} else {

			B.box( 'city', S.w / 2, H - 0.125, - S.d / 2, S.w, 0.25, S.d, {
				tint: rt, data: rd, skip: NY, grain: 0, topData: [ LAYER.ROOF, S.seed, S.w, S.d ],
			} );

		}

		// parapets
		const par = ( x0, x1, z0, z1 ) => this.box( x0, x1, H, H + ph, z0, z1, this.wall, S.tint, NY );
		const cap = ( x0, x1, z0, z1, top = 0.06 ) => this.box( x0 - 0.03, x1 + 0.03, H + ph, H + ph + top, z0 - 0.03, z1 + 0.03, this.trim, S.trimTint, NY );
		const xs = C ? S.w - C.w : S.w, zs = C ? - C.d : 0;
		par( 0, xs, - pw, 0 ); cap( 0, xs, - pw, 0 );
		par( 0, S.w, - S.d, - S.d + pw ); cap( 0, S.w, - S.d, - S.d + pw );
		par( 0, pw, - S.d + pw, - pw ); cap( 0, pw, - S.d + pw, - pw, 0.052 );
		par( S.w - pw, S.w, - S.d + pw, zs - ( C ? 0 : pw ) ); cap( S.w - pw, S.w, - S.d + pw, zs - ( C ? 0 : pw ), 0.052 );

		if ( ! S.detail ) return;
		out.roofObs = [];
		const reserve = ( x, z, r ) => {

			const p = B.toWorld( x, H, z );
			if ( out.roofObs.some( o => Math.hypot( p.x - o.x, p.z - o.z ) < r + o.r - 0.25 ) ) return false;
			out.roofObs.push( { x: p.x, z: p.z, r } );
			return true;

		};
		// stair house with its door
		const sx = 0.6 + rand() * Math.max( 0.1, ( C ? S.w - C.w : S.w ) - 4.2 ), sz = - S.d + 0.6 + rand() * Math.max( 0.1, S.d - 4.5 );
		reserve( sx + 1.4, sz + 1.5, 2.25 );
		this.box( sx, sx + 2.8, H, H + 2.6, sz, sz + 3.0, this.wall, S.tint, NY );
		this.box( sx - 0.1, sx + 2.9, H + 2.6, H + 2.75, sz - 0.1, sz + 3.1, rd, rt, 0 );
		this.box( sx + 0.9, sx + 1.9, H, H + 2.1, sz + 3.0, sz + 3.04, [ LAYER.PAINT, S.seed + 4, 0.8, S.damage ], pick( rand, SHUTTER_TINTS ), NZ );
		// water tanks on a steel stand, satellite dishes
		const nt = 1 + Math.floor( rand() * 3 );
		for ( let k = 0; k < nt; k ++ ) {

			const tx = 1 + rand() * ( S.w - 2 ), tz = - S.d + 1 + rand() * ( S.d - 2 );
			if ( C && tx > S.w - C.w - 0.8 && tz > - C.d - 0.8 ) continue;
			const tt = pick( rand, TANK_TINTS );
			const r = 0.45 + rand() * 0.2, hh = 0.9 + rand() * 0.5;
			const stand = rand() < 0.6 ? 0.6 : 0;
			if ( ! reserve( tx, tz, r + 0.35 ) ) continue;
			if ( stand ) for ( const [ dx, dz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) this.box( tx + dx * r * 0.7 - 0.03, tx + dx * r * 0.7 + 0.03, H, H + stand, tz + dz * r * 0.7 - 0.03, tz + dz * r * 0.7 + 0.03, [ LAYER.RUST, S.seed, 0.6, S.damage ], [ 0.4, 0.38, 0.35 ], 0 );
			B.cyl( 'city', tx, H + stand, tz, r, r, hh, { segs: 14, tint: tt, data: [ LAYER.PAINT, S.seed + k * 2.1, 0.7, S.damage ] } );

		}

		if ( rand() < 0.75 ) {

			const nd = 1 + Math.floor( rand() * 3 );
			for ( let k = 0; k < nd; k ++ ) {

				const dx = 0.8 + rand() * ( S.w - 1.6 );
				const dz = - pw - 0.3;
				const yaw = rand() * 0.6 - 0.3;
				if ( ! reserve( dx, dz, 0.7 ) ) continue;
				B.rod( 'city', [ dx, H, dz ], [ dx, H + 0.9, dz ], 0.025, 0.025, { tint: [ 0.5, 0.5, 0.5 ], data: [ LAYER.PAINT, S.seed, 0.5, S.damage ], segs: 5 } );
				B.cyl( 'city', dx, H + 0.75, dz + 0.05, 0.42, 0.42, 0.03, { rx: 1.1, ry: yaw, segs: 16, tint: [ 0.82, 0.82, 0.8 ], data: [ LAYER.PAINT, S.seed + k, 0.6, S.damage ] } );

			}

		}

	}

	// ---------------------------------------------------------------- collapsed corner

	collapsedCorner( out ) {

		const { S, rand } = this;
		const C = S.collapse;
		const H = this.H;
		const yk = S.fh0 + ( C.keep - 1 ) * S.fh;
		const xc = S.w - C.w, zc = - C.d;
		const D = [ LAYER.REBAR, S.seed + 11, 1, Math.max( 0.6, S.damage ) ];
		const t = [ 0.78, 0.76, 0.72 ];
		// the broken slab left on top of the last floor, then the cut walls facing the gap
		this.box( xc, S.w, yk - 0.25, yk, zc, 0, D, t, 0 );
		this.box( xc - 0.25, xc, yk, H, zc, 0, D, t, NX );
		this.box( xc, S.w, yk, H, zc - 0.25, zc, D, t, NZ );
		// slab stubs at each lost floor, sagging, rebar sticking out
		for ( let f = C.keep; f < S.floors; f ++ ) {

			const y = S.fh0 + ( f - 1 ) * S.fh;
			const len = 0.3 + rand() * 0.9;
			const sag = rand() * 0.25;
			this.B.box( 'city', xc + len / 2, y - 0.12 - sag / 2, zc / 2, len, 0.24, - zc, { rz: - sag / Math.max( len, 0.3 ), tint: t, data: D } );
			this.B.box( 'city', ( xc + S.w ) / 2, y - 0.12 - sag / 2, zc + len / 2, C.w, 0.24, len, { rx: sag / Math.max( len, 0.3 ), tint: t, data: D } );
			for ( let k = 0; k < 6; k ++ ) {

				const z = zc * rand();
				this.B.rod( 'city', [ xc + len, y - 0.15, z ], [ xc + len + 0.3 + rand() * 0.5, y - 0.3 - rand() * 0.6, z + ( rand() - 0.5 ) * 0.4 ], 0.008, 0.008, { tint: [ 0.45, 0.35, 0.3 ], data: [ LAYER.RUST, S.seed, 1, 1 ], segs: 4 } );

			}

		}

		// rubble heaped on the broken slab and below the corner
		for ( let k = 0; k < 18; k ++ ) {

			const s = 0.2 + rand() * 0.6;
			this.B.box( 'city', xc + rand() * C.w, yk + s * 0.3, zc * rand(), s, s * 0.5, s * 0.8, { ry: rand() * 3, rx: rand() * 0.8, rz: rand() * 0.8, tint: t, data: [ pick( rand, [ LAYER.RUBBLE, LAYER.CONCRETE, LAYER.REBAR ] ), S.seed + k, 1, 1 ] } );

		}

		out.rubble.push( { corner: true, x: S.w - C.w * 0.3, z: 2.0, r: Math.max( 3, C.w * 0.8 ), h: 1.2 + ( S.floors - C.keep ) * 0.5 } );

	}

}

// ---------------------------------------------------------------- specs

const STYLES = {
	concrete: { layers: [ LAYER.CAST, LAYER.CAST, LAYER.PLASTER, LAYER.CONCRETE_WALL ], tints: [ [ 0.92, 0.9, 0.86 ], [ 0.82, 0.8, 0.76 ], [ 0.95, 0.92, 0.85 ], [ 0.75, 0.74, 0.72 ] ], floors: [ 3, 5 ], spacing: [ 3.0, 3.6 ], bands: 0.6 },
	plaster: { layers: [ LAYER.BEIGE, LAYER.BEIGE, LAYER.PLASTER, LAYER.CRACKED ], tints: [ [ 1, 0.95, 0.85 ], [ 0.95, 0.9, 0.82 ], [ 0.9, 0.88, 0.84 ], [ 1, 0.92, 0.78 ] ], floors: [ 2, 4 ], spacing: [ 3.2, 4.0 ], bands: 0.8 },
	stone: { layers: [ LAYER.STONE ], tints: [ [ 0.95, 0.92, 0.86 ], [ 0.85, 0.82, 0.76 ] ], floors: [ 2, 3 ], spacing: [ 3.4, 4.2 ], bands: 0.3 },
};

// rand: mulberry32; opts: { w, d, sides, shops, damage, detail, floors?, style? }
export function makeBuildingSpec( rand, opts ) {

	const styleName = opts.style || ( rand() < 0.55 ? 'concrete' : rand() < 0.75 ? 'plaster' : 'stone' );
	const st = STYLES[ styleName ];
	const floors = opts.floors ?? ( st.floors[ 0 ] + Math.floor( rand() * ( st.floors[ 1 ] - st.floors[ 0 ] + 1 ) ) );
	const damage = Math.min( 1, Math.max( 0, opts.damage ?? rand() ) );
	const spec = {
		style: styleName,
		w: opts.w, d: opts.d, floors,
		fh: 3.2 + rand() * 0.3,
		fh0: opts.shops ? 3.9 : 3.4,
		layer: pick( rand, st.layers ),
		tint: pick( rand, st.tints ),
		trimLayer: LAYER.CONCRETE,
		trimTint: [ 0.8, 0.78, 0.74 ],
		seed: Math.floor( rand() * 1000 ) + 0.25,
		grime: 0.5 + rand() * 0.5,
		damage,
		sides: opts.sides,
		shops: !! opts.shops,
		balconies: styleName === 'concrete' ? 0.5 : 0.2,
		spacing: st.spacing[ 0 ] + rand() * ( st.spacing[ 1 ] - st.spacing[ 0 ] ),
		winW: 1.2 + rand() * 0.35,
		winH: 1.35 + rand() * 0.25,
		bands: rand() < st.bands,
		collapse: null,
		holes: [],
		detail: opts.detail ?? 1,
	};

	// heavy damage: a collapsed corner, shell holes in the street front
	if ( spec.detail && floors >= 3 && damage > 0.7 && rand() < 0.5 && spec.w > 9 ) {

		spec.collapse = { w: Math.min( spec.w * 0.5, 4 + rand() * 4 ), d: Math.min( spec.d * 0.6, 4 + rand() * 4 ), keep: 1 + Math.floor( rand() * ( floors - 2 ) ) };

	}

	if ( spec.detail && damage > 0.35 ) {

		const nh = Math.floor( damage * 3 * rand() );
		for ( let k = 0; k < nh; k ++ ) spec.holes.push( { side: 0, f: 1 + Math.floor( rand() * ( floors - 1 ) ), i: Math.floor( rand() * Math.max( 1, spec.w / 3.2 - 1 ) ) } );

	}

	return spec;

}
