import { Group, Mesh, Vector3 } from '../engine/index.js';
import { Builder, Part } from './GeoBuilder.js';
import { mulberry32 } from '../util/Noise.js';
import { useStaticVelocity } from '../post/CameraVelocity.js';
import { LAYER } from './CityMaterial.js';
import { BuildingBuilder, makeBuildingSpec } from './Building.js';
import { powerPole, wire, car, tWall, jersey, sandbags, rubbleHeap, scatterDebris, streetLamp } from './Props.js';

// The playable Mosul block: a main street (along x) crossing a side street (along z), lined with
// houses and apartment blocks, wrecked cars, power poles and tangled wires, rubble; barricades of
// T-walls and wrecks close the streets at the edge of the play area, and the city continues beyond
// (simplified buildings, a skyline) into the haze.
//
// Geometry is generated per 40 m chunk (one mesh per material per chunk, for culling). The collision
// world (Colliders) gets building footprints, wrecks, barriers, heaps and the play-area boundary.
// `fires` lists spots the fire / smoke effects attach to: { position, size, kind: 'car' | 'window' | 'heap' }.

export const STREET = {
	main: { road: 4.5, walk: 7.0 }, // half widths: asphalt, asphalt + sidewalk
	cross: { road: 3.5, walk: 5.5 },
	play: { x: 98, z: 84 }, // barricades
	extent: { x: 210, z: 180 }, // the streets continue to here
};

const CHUNK = 40;
const FAR_CHUNK = 192;
const PLAY_PAD = 4;

export class City {

	// outskirts: half size (m) of the simplified city around the core (0: none)
	constructor( { scene, colliders, materials, seed = 20170710, outskirts = 0 } ) {

		this.scene = scene;
		this.colliders = colliders;
		this.materials = materials;
		this.rand = mulberry32( seed );
		this.group = new Group();
		this.group.name = 'city';
		this.chunks = new Map();
		this.farChunks = new Map();
		this.emptyLots = [];
		this.farBuildings = [];
		this.fires = [];
		this.lots = [];
		this.stats = { buildings: 0, triangles: 0, meshes: 0 };

		this.buildStreets();
		this.planLots();
		this.buildBuildings();
		this.buildProps();
		this.buildBoundary();
		if ( outskirts > 0 ) this.buildOutskirts( outskirts );
		this.finish();
		scene.add( this.group );

	}

	// builder of the chunk containing (x, z)
	at( x, z ) {

		const k = Math.floor( x / CHUNK ) + ',' + Math.floor( z / CHUNK );
		let b = this.chunks.get( k );
		if ( ! b ) {

			b = new Builder();
			this.chunks.set( k, b );

		}

		return b;

	}

	inPlay( x, z, pad = 0 ) {

		return Math.abs( x ) < STREET.play.x + pad && Math.abs( z ) < STREET.play.z + pad;

	}

	// ---------------------------------------------------------------- streets

	// flat quad on the ground with road-local uv (u across from the centre line, v along)
	groundQuad( x0, x1, z0, z1, y, data, tint, alongX ) {

		const p = [ x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1 ];
		const cx = alongX ? 0 : ( x0 + x1 ) / 2, cz = alongX ? ( z0 + z1 ) / 2 : 0;
		const uv = [];
		for ( let i = 0; i < 4; i ++ ) {

			const x = p[ i * 3 ], z = p[ i * 3 + 2 ];
			uv.push( alongX ? z - cz : x - cx, alongX ? x : z );

		}

		const part = new Part( p, [ 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0 ], uv, [ 0, 2, 1, 0, 3, 2 ] );
		// split long strips across chunks so culling works
		const B = this.at( ( x0 + x1 ) / 2, ( z0 + z1 ) / 2 );
		B.part( 'city', part, 0, 0, 0, { tint, data } );

	}

	// a road strip cut into chunk-sized pieces
	road( a0, a1, half, alongX, marking ) {

		const asphalt = [ 0.95, 0.95, 0.95 ];
		for ( let a = a0; a < a1 - 1e-3; a += CHUNK ) {

			const b = Math.min( a1, a + CHUNK );
			if ( alongX ) this.groundQuad( a, b, - half, half, 0, [ LAYER.ASPHALT, 3.1, marking ? half : 0, 0.3 ], asphalt, true );
			else this.groundQuad( - half, half, a, b, 0, [ LAYER.ASPHALT, 5.7, marking ? half : 0, 0.3 ], asphalt, false );

		}

	}

	// zebra crossing: stripes along the crossing (u), `width` across it
	crossing( cx, cz, len, width, alongX ) {

		const x0 = alongX ? cx - width / 2 : cx - len / 2, x1 = alongX ? cx + width / 2 : cx + len / 2;
		const z0 = alongX ? cz - len / 2 : cz - width / 2, z1 = alongX ? cz + len / 2 : cz + width / 2;
		const p = [ x0, 0.002, z0, x1, 0.002, z0, x1, 0.002, z1, x0, 0.002, z1 ];
		const uv = [];
		for ( let i = 0; i < 4; i ++ ) {

			const x = p[ i * 3 ], z = p[ i * 3 + 2 ];
			uv.push( alongX ? z - cz + len : x - cx + len, alongX ? x - cx : z - cz );

		}

		const part = new Part( p, [ 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0 ], uv, [ 0, 2, 1, 0, 3, 2 ] );
		this.at( cx, cz ).part( 'city', part, 0, 0, 0, { tint: [ 0.95, 0.95, 0.95 ], data: [ LAYER.ASPHALT, 3.1, - width / 2 + 0.2, 0.3 ] } );

	}

	// raised sidewalk with a curb on the road side
	sidewalk( x0, x1, z0, z1, curbSide ) {

		const h = 0.15;
		const cw = 0.18, ch = 0.17;
		// the paving stops at the curb (coplanar faces flicker)
		const px0 = curbSide === '-x' ? x0 + cw : x0, px1 = curbSide === '+x' ? x1 - cw : x1;
		const pz0 = curbSide === '-z' ? z0 + cw : z0, pz1 = curbSide === '+z' ? z1 - cw : z1;
		for ( let a = x0; a < x1 - 1e-3; a += CHUNK ) {

			const b = Math.min( x1, a + CHUNK );
			for ( let c = z0; c < z1 - 1e-3; c += CHUNK ) {

				const d = Math.min( z1, c + CHUNK );
				const va = Math.max( a, px0 ), vb = Math.min( b, px1 ), vc = Math.max( c, pz0 ), vd = Math.min( d, pz1 );
				if ( vb > va && vd > vc ) this.at( ( a + b ) / 2, ( c + d ) / 2 ).box( 'city', ( va + vb ) / 2, h / 2, ( vc + vd ) / 2, vb - va, h, vd - vc, { tint: [ 0.9, 0.88, 0.84 ], data: [ LAYER.PAVEMENT, 7.3, 0.6, 0.2 ], skip: 8 } );
				if ( this.inPlay( ( a + b ) / 2, ( c + d ) / 2, 10 ) ) this.colliders.addBox( new Vector3( ( a + b ) / 2, h / 2, ( c + d ) / 2 ), new Vector3( ( b - a ) / 2, h / 2, ( d - c ) / 2 ), 0, { walkable: true, solid: false, tag: 'sidewalk' } );

			}

		}

		// curb stones
		const curb = [ LAYER.CONCRETE, 8.1, 0.7, 0.3 ], ct = [ 0.82, 0.8, 0.76 ];
		const seg = ( ax0, ax1, az0, az1 ) => {

			for ( let a = ax0; a < ax1 - 1e-3; a += CHUNK ) {

				const b = Math.min( ax1, a + CHUNK );
				for ( let c = az0; c < az1 - 1e-3; c += CHUNK ) {

					const d = Math.min( az1, c + CHUNK );
					this.at( ( a + b ) / 2, ( c + d ) / 2 ).box( 'city', ( a + b ) / 2, ch / 2, ( c + d ) / 2, b - a, ch, d - c, { tint: ct, data: curb, skip: 8 } );

				}

			}

		};

		if ( curbSide === '-z' ) seg( x0, x1, z0, z0 + cw );
		if ( curbSide === '+z' ) seg( x0, x1, z1 - cw, z1 );
		if ( curbSide === '-x' ) seg( x0, x0 + cw, z0, z1 );
		if ( curbSide === '+x' ) seg( x1 - cw, x1, z0, z1 );

	}

	buildStreets() {

		const { main, cross, extent } = STREET;
		const E = extent;
		// dirt everywhere under the city
		for ( let x = - E.x - 120; x < E.x + 120; x += CHUNK ) for ( let z = - E.z - 120; z < E.z + 120; z += CHUNK ) {

			this.groundQuad( x, x + CHUNK, z, z + CHUNK, - 0.01, [ LAYER.DIRT, 1.3, 0, 0.2 ], [ 0.56, 0.54, 0.51 ], true );

		}

		// and out to the horizon, under the skyline (it fades into the haze)
		this.groundQuad( - 6000, 6000, - 6000, 6000, - 0.04, [ LAYER.DIRT, 2.1, 0, 0.1 ], [ 0.5, 0.48, 0.46 ], true );

		// main street, crossings either side of the junction, the junction itself
		this.road( - E.x, - cross.walk - 3, main.road, true, true );
		this.road( cross.walk + 3, E.x, main.road, true, true );
		this.road( - cross.walk - 3, cross.walk + 3, main.road, true, false );
		this.crossing( cross.walk + 1.5, 0, main.road * 2, 3, true );
		this.crossing( - cross.walk - 1.5, 0, main.road * 2, 3, true );
		// side street
		for ( const s of [ - 1, 1 ] ) {

			const a = s > 0 ? main.road : - E.z, b = s > 0 ? E.z : - main.road;
			const n0 = s > 0 ? main.walk + 3 : - E.z, n1 = s > 0 ? E.z : - main.walk - 3;
			this.road( n0, n1, cross.road, false, true );
			this.road( s > 0 ? a : - main.walk - 3, s > 0 ? main.walk + 3 : b, cross.road, false, false );
			this.crossing( 0, s * ( main.walk + 1.5 ), cross.road * 2, 3, false );

		}

		// sidewalks: main street (split by the side street), side street (beyond the main sidewalks)
		for ( const sz of [ - 1, 1 ] ) {

			const z0 = sz > 0 ? main.road : - main.walk, z1 = sz > 0 ? main.walk : - main.road;
			this.sidewalk( - E.x, - cross.road, z0, z1, sz > 0 ? '-z' : '+z' );
			this.sidewalk( cross.road, E.x, z0, z1, sz > 0 ? '-z' : '+z' );

		}

		for ( const sx of [ - 1, 1 ] ) {

			const x0 = sx > 0 ? cross.road : - cross.walk, x1 = sx > 0 ? cross.walk : - cross.road;
			this.sidewalk( x0, x1, main.walk, E.z, sx > 0 ? '-x' : '+x' );
			this.sidewalk( x0, x1, - E.z, - main.walk, sx > 0 ? '-x' : '+x' );

		}

	}

	// ---------------------------------------------------------------- lots

	// lots in world space: { x0, x1, z0, z1, front: '-z' | '+z' | '-x' | '+x', detail, shops }
	planLots() {

		const { rand } = this;
		const { main, cross, extent } = STREET;
		const lots = this.lots;
		const row = ( along, a0, a1, sideSign, frontAt, front, depthFn, opts = {} ) => {

			// along 'x': lots spread over x, front at z = frontAt; along 'z' likewise
			let a = a0;
			const dir = Math.sign( a1 - a0 );
			let first = true;
			while ( ( a1 - a ) * dir > 6 ) {

				if ( ! first && rand() < 0.12 ) a += dir * ( 2.5 + rand() * 2 ); // alley
				const w = Math.min( Math.abs( a1 - a ), 8 + rand() * 9 );
				const d = depthFn( first );
				const lo = Math.min( a, a + dir * w ), hi = Math.max( a, a + dir * w );
				const deep = frontAt + sideSign * d;
				const lot = along === 'x'
					? { x0: lo, x1: hi, z0: Math.min( frontAt, deep ), z1: Math.max( frontAt, deep ), front }
					: { x0: Math.min( frontAt, deep ), x1: Math.max( frontAt, deep ), z0: lo, z1: hi, front };
				const cxl = ( lot.x0 + lot.x1 ) / 2, czl = ( lot.z0 + lot.z1 ) / 2;
				lot.detail = this.inPlay( cxl, czl, 12 ) ? 1 : 0;
				lot.shops = opts.shops && rand() < 0.75;
				lot.vacant = ! first && lot.detail && rand() < 0.07;
				lots.push( lot );
				a += dir * w;
				first = false;

			}

			return lots;

		};

		const cornerDepth = {};
		for ( const sx of [ - 1, 1 ] ) for ( const sz of [ - 1, 1 ] ) {

			// main street rows (shops on the ground floors), the first lot is the corner building
			const d0 = 13 + rand() * 4;
			cornerDepth[ sx + ',' + sz ] = d0;
			const i0 = lots.length;
			row( 'x', sx * cross.walk, sx * extent.x, sz, sz * main.walk, sz > 0 ? '-z' : '+z', ( first ) => first ? d0 : 12 + rand() * 5, { shops: true } );
			// side street rows start behind the corner building and stay within its width (the main
			// street lots after it may be deeper)
			const cornerW = lots[ i0 ].x1 - lots[ i0 ].x0;
			row( 'z', sz * ( main.walk + d0 ), sz * extent.z, sx, sx * cross.walk, sx > 0 ? '-x' : '+x', () => Math.min( 11 + rand() * 4, cornerW ), { shops: false } );

		}

		// a back row behind the main street fronts (fills the views through alleys)
		const back = [];
		for ( const sx of [ - 1, 1 ] ) for ( const sz of [ - 1, 1 ] ) {

			let a = sx * ( cross.walk + 22 );
			while ( Math.abs( a ) < 120 ) {

				const w = 10 + rand() * 10;
				const z0 = sz * ( main.walk + 19 + rand() * 3 );
				const d = 10 + rand() * 6;
				back.push( { x0: Math.min( a, a + sx * w ), x1: Math.max( a, a + sx * w ), z0: Math.min( z0, z0 + sz * d ), z1: Math.max( z0, z0 + sz * d ), front: sz > 0 ? '-z' : '+z', detail: 0, back: true } );
				a += sx * ( w + 1 + rand() * 3 );

			}

		}

		this.lots.push( ...back );

	}

	// which kind each local side of a lot is: 'street' (on a street frontage), 'blank' (a neighbour
	// touches it), 'plain'
	sidesOf( lot, frame ) {

		const { main, cross } = STREET;
		const sides = [];
		for ( let s = 0; s < 4; s ++ ) {

			const n = frame.normals[ s ];
			let kind = 'plain';
			// the plane of that side
			const plane = n.x > 0.5 ? lot.x1 : n.x < - 0.5 ? lot.x0 : n.z > 0.5 ? lot.z1 : lot.z0;
			const axisX = Math.abs( n.x ) > 0.5;
			if ( axisX && Math.abs( Math.abs( plane ) - cross.walk ) < 0.05 && Math.sign( plane ) === - Math.sign( n.x ) ) kind = 'street';
			if ( ! axisX && Math.abs( Math.abs( plane ) - main.walk ) < 0.05 && Math.sign( plane ) === - Math.sign( n.z ) ) kind = 'street';
			if ( kind !== 'street' ) {

				for ( const o of this.lots ) {

					if ( o === lot || o.vacant ) continue;
					if ( axisX ) {

						const touch = Math.abs( ( n.x > 0 ? o.x0 : o.x1 ) - plane ) < 0.05;
						if ( touch && o.z1 > lot.z0 + 0.5 && o.z0 < lot.z1 - 0.5 ) kind = 'blank';

					} else {

						const touch = Math.abs( ( n.z > 0 ? o.z0 : o.z1 ) - plane ) < 0.05;
						if ( touch && o.x1 > lot.x0 + 0.5 && o.x0 < lot.x1 - 0.5 ) kind = 'blank';

					}

				}

			}

			sides.push( kind );

		}

		return sides;

	}

	// building frame for a lot: origin, yaw, footprint w (along the front) / d, world normals of the
	// local sides [ +z front, +x right, -z back, -x left ]
	frameOf( lot ) {

		const W = lot.x1 - lot.x0, D = lot.z1 - lot.z0;
		const v = ( x, z ) => new Vector3( x, 0, z );
		switch ( lot.front ) {

			case '-z': return { x: lot.x1, z: lot.z0, ry: Math.PI, w: W, d: D, normals: [ v( 0, - 1 ), v( - 1, 0 ), v( 0, 1 ), v( 1, 0 ) ] };
			case '+z': return { x: lot.x0, z: lot.z1, ry: 0, w: W, d: D, normals: [ v( 0, 1 ), v( 1, 0 ), v( 0, - 1 ), v( - 1, 0 ) ] };
			case '-x': return { x: lot.x0, z: lot.z0, ry: - Math.PI / 2, w: D, d: W, normals: [ v( - 1, 0 ), v( 0, 1 ), v( 1, 0 ), v( 0, - 1 ) ] };
			default: return { x: lot.x1, z: lot.z1, ry: Math.PI / 2, w: D, d: W, normals: [ v( 1, 0 ), v( 0, - 1 ), v( - 1, 0 ), v( 0, 1 ) ] };

		}

	}

	// ---------------------------------------------------------------- buildings

	buildBuildings() {

		const { rand } = this;
		for ( const lot of this.lots ) {

			if ( lot.vacant ) {

				// a flattened house: a big heap and a stub of wall
				const cx = ( lot.x0 + lot.x1 ) / 2, cz = ( lot.z0 + lot.z1 ) / 2;
				const r = Math.min( lot.x1 - lot.x0, lot.z1 - lot.z0 ) * 0.45;
				const heap = rubbleHeap( this.at( cx, cz ), cx, cz, r, 1.6 + rand() * 1.4, { rand, seed: cx + cz } );
				this.colliders.addCylinder( heap.x, heap.z, heap.r * 0.7, 0, heap.h, { tag: 'rubble' } );
				if ( rand() < 0.5 ) this.fires.push( { position: new Vector3( cx, heap.h * 0.6, cz ), size: 0.6, kind: 'heap' } );
				continue;

			}

			const frame = this.frameOf( lot );
			const sides = this.sidesOf( lot, frame );
			const cx = ( lot.x0 + lot.x1 ) / 2, cz = ( lot.z0 + lot.z1 ) / 2;
			// the fighting got worse toward the east end of the main street
			const front = Math.max( 0, Math.min( 1, ( cx + 60 ) / 160 ) );
			const spec = makeBuildingSpec( rand, {
				w: frame.w, d: frame.d, sides, shops: lot.shops, detail: lot.detail,
				damage: 0.2 + front * 0.55 + ( rand() - 0.5 ) * 0.4,
				floors: lot.back ? 3 + Math.floor( rand() * 4 ) : undefined,
			} );
			const B = this.at( cx, cz );
			B.pushAt( frame.x, 0, frame.z, frame.ry );
			const out = new BuildingBuilder( B ).build( spec, rand );
			B.pop();
			this.stats.buildings ++;
			lot.height = out.height;
			lot.spec = spec;

			if ( this.inPlay( cx, cz, 25 ) ) this.colliders.addBox( new Vector3( cx, out.height / 2, cz ), new Vector3( ( lot.x1 - lot.x0 ) / 2, out.height / 2, ( lot.z1 - lot.z0 ) / 2 ), 0, { tag: 'building' } );
			// rubble below holes and collapsed corners, in world space
			const c = Math.cos( frame.ry ), s = Math.sin( frame.ry );
			const toWorld = ( lx, lz ) => [ frame.x + lx * c + lz * s, frame.z - lx * s + lz * c ];
			for ( const r of out.rubble ) {

				let wx, wz;
				if ( r.corner ) [ wx, wz ] = toWorld( r.x, r.z );
				else if ( r.face.side === 0 ) [ wx, wz ] = toWorld( r.x, 1.2 );
				else continue;
				const heap = rubbleHeap( this.at( wx, wz ), wx, wz, r.r, r.h, { rand, seed: wx * 0.37 + wz } );
				if ( lot.detail && heap.h > 0.7 ) this.colliders.addCylinder( heap.x, heap.z, heap.r * 0.6, 0, heap.h, { tag: 'rubble' } );

			}

			// burning rooms: a few windows of the damaged street fronts
			if ( lot.detail && sides[ 0 ] === 'street' && spec.damage > 0.6 && rand() < 0.35 ) {

				const fl = 1 + Math.floor( rand() * Math.max( 1, spec.floors - 1 ) );
				const y = spec.fh0 + ( fl - 1 ) * spec.fh + 1.6;
				const along = 2 + rand() * Math.max( 1, frame.w - 4 );
				const [ wx, wz ] = toWorld( along, - 0.6 );
				this.fires.push( { position: new Vector3( wx, y, wz ), size: 1.2, kind: 'window', normal: frame.normals[ 0 ].clone() } );

			}

		}

	}

	// ---------------------------------------------------------------- outskirts

	farAt( x, z ) {

		const k = Math.floor( x / FAR_CHUNK ) + ',' + Math.floor( z / FAR_CHUNK );
		let b = this.farChunks.get( k );
		if ( ! b ) {

			b = new Builder();
			this.farChunks.set( k, b );

		}

		return b;

	}

	// a footprint overlaps a core lot or a core street (+ margin)
	blocked( x0, x1, z0, z1 ) {

		const m = 2;
		if ( z1 > - STREET.main.walk - m && z0 < STREET.main.walk + m ) return true;
		if ( x1 > - STREET.cross.walk - m && x0 < STREET.cross.walk + m ) return true;
		for ( const l of this.lots ) if ( x1 > l.x0 - m && x0 < l.x1 + m && z1 > l.z0 - m && z0 < l.z1 + m ) return true;
		return false;

	}

	// Blocks on a 64 m street grid out to `half` metres, around the detailed core: each block split into
	// lots, each lot one box (FACADE layer: wall scan + the window grid in the shader) with a parapet,
	// sometimes a stair house and water tanks; some lots are ruins or empty.
	buildOutskirts( half ) {

		const { rand } = this;
		const { extent } = STREET;
		const G = 64, road = 5;
		const n = Math.ceil( half / G );
		const inCore = ( x0, x1, z0, z1 ) => x1 > - extent.x - 4 && x0 < extent.x + 4 && z1 > - extent.z - 4 && z0 < extent.z + 4;
		const quad = ( x0, x1, z0, z1, y, data, tint, alongX ) => {

			const p = [ x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1 ];
			const uv = [];
			for ( let i = 0; i < 4; i ++ ) uv.push( alongX ? p[ i * 3 + 2 ] - ( z0 + z1 ) / 2 : p[ i * 3 ] - ( x0 + x1 ) / 2, alongX ? p[ i * 3 ] : p[ i * 3 + 2 ] );
			this.farAt( ( x0 + x1 ) / 2, ( z0 + z1 ) / 2 ).part( 'city', new Part( p, [ 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0 ], uv, [ 0, 2, 1, 0, 3, 2 ] ), 0, 0, 0, { tint, data } );

		};

		// streets: grid lines, cut around the core, in 256 m pieces
		const asphalt = [ 0.92, 0.92, 0.92 ];
		for ( let k = - n; k <= n; k ++ ) {

			const c = k * G;
			for ( let a = - n * G; a < n * G; a += 256 ) {

				const b = Math.min( n * G, a + 256 );
				// along x at z = c
				const segs = inCore( a, b, c - road, c + road ) ? [ [ a, Math.min( b, - extent.x ) ], [ Math.max( a, extent.x ), b ] ] : [ [ a, b ] ];
				for ( const [ u0, u1 ] of segs ) if ( u1 > u0 ) quad( u0, u1, c - road, c + road, 0.0, [ LAYER.ASPHALT, 4.4 + k, road, 0.3 ], asphalt, true );
				const segsZ = inCore( c - road, c + road, a, b ) ? [ [ a, Math.min( b, - extent.z ) ], [ Math.max( a, extent.z ), b ] ] : [ [ a, b ] ];
				for ( const [ u0, u1 ] of segsZ ) if ( u1 > u0 ) quad( c - road, c + road, u0, u1, 0.002, [ LAYER.ASPHALT, 6.6 + k, k % 2 ? 0 : road, 0.3 ], asphalt, false );

			}

		}

		// blocks
		const wall = [ [ 0.95, 0.93, 0.88 ], [ 0.85, 0.83, 0.79 ], [ 1, 0.95, 0.85 ], [ 0.8, 0.79, 0.77 ], [ 0.92, 0.88, 0.8 ] ];
		const roofT = [ 0.62, 0.6, 0.56 ];
		for ( let i = - n; i < n; i ++ ) for ( let j = - n; j < n; j ++ ) {

			const bx0 = i * G + road + 1, bx1 = ( i + 1 ) * G - road - 1;
			const bz0 = j * G + road + 1, bz1 = ( j + 1 ) * G - road - 1;
			const core = inCore( bx0, bx1, bz0, bz1 );
			// lots: 2-3 along x, 2 along z
			const nx = 2 + Math.floor( rand() * 2 ), nz = 2;
			const lw = ( bx1 - bx0 ) / nx, ld = ( bz1 - bz0 ) / nz;
			for ( let a = 0; a < nx; a ++ ) for ( let b = 0; b < nz; b ++ ) {

				const r = rand();
				const x0 = bx0 + a * lw + 0.5, x1 = x0 + lw - 1 - rand() * 3;
				const z0 = bz0 + b * ld + 0.5, z1 = z0 + ld - 1 - rand() * 3;
				const cx = ( x0 + x1 ) / 2, cz = ( z0 + z1 ) / 2;
				if ( core && this.blocked( x0, x1, z0, z1 ) ) continue;
				const B = this.farAt( cx, cz );
				const seed = Math.floor( rand() * 1000 ) + 0.5;
				const damage = Math.min( 1, 0.25 + rand() * 0.6 );
				if ( r < 0.06 ) {

					// empty lot (a target site can go here)
					if ( ! core ) this.emptyLots.push( { x0: bx0 + a * lw, x1: bx0 + ( a + 1 ) * lw, z0: bz0 + b * ld, z1: bz0 + ( b + 1 ) * ld } );
					continue;

				}

				if ( r < 0.12 ) {

					// ruin: a stub of the building and a heap
					const h = 2 + rand() * 4;
					B.box( 'city', cx, h / 2, cz, ( x1 - x0 ) * 0.6, h, ( z1 - z0 ) * 0.5, { tint: wall[ 0 ], data: [ LAYER.FACADE, seed, 0.9, 1 ] } );
					rubbleHeap( B, cx + ( rand() - 0.5 ) * 4, cz + ( rand() - 0.5 ) * 4, Math.min( x1 - x0, z1 - z0 ) * 0.45, 2 + rand() * 2, { rand, seed } );
					continue;

				}

				const fb = { x0, x1, z0, z1 };
				this.farBuildings.push( fb );
				const floors = 2 + Math.floor( Math.pow( rand(), 1.4 ) * 5 );
				const H = floors * 3.25 + 0.4;
				fb.h = H;
				const tint = wall[ Math.floor( rand() * wall.length ) ];
				B.box( 'city', cx, H / 2, cz, x1 - x0, H, z1 - z0, { tint, data: [ LAYER.FACADE, seed, 0.7, damage ], skip: 8 } );
				// parapet
				const ph = 0.9, pt = 0.2;
				const pd = [ LAYER.FACADE, seed, 0.7, damage ];
				B.box( 'city', cx, H + ph / 2, z1 - pt / 2, x1 - x0, ph, pt, { tint, data: pd, skip: 8 } );
				B.box( 'city', cx, H + ph / 2, z0 + pt / 2, x1 - x0, ph, pt, { tint, data: pd, skip: 8 } );
				B.box( 'city', x0 + pt / 2, H + ph / 2, cz, pt, ph, z1 - z0 - 2 * pt, { tint, data: pd, skip: 8 } );
				B.box( 'city', x1 - pt / 2, H + ph / 2, cz, pt, ph, z1 - z0 - 2 * pt, { tint, data: pd, skip: 8 } );
				if ( rand() < 0.6 ) {

					const sx = x0 + 1 + rand() * Math.max( 0.1, x1 - x0 - 5 ), sz = z0 + 1 + rand() * Math.max( 0.1, z1 - z0 - 5 );
					B.box( 'city', sx + 1.4, H + 1.3, sz + 1.5, 2.8, 2.6, 3, { tint: roofT, data: [ LAYER.CONCRETE, seed + 1, 0.7, damage ], skip: 8 } );

				}

				const tanks = Math.floor( rand() * 3 );
				for ( let k = 0; k < tanks; k ++ ) {

					const tx = x0 + 1.2 + rand() * Math.max( 0.1, x1 - x0 - 2.4 ), tz = z0 + 1.2 + rand() * Math.max( 0.1, z1 - z0 - 2.4 );
					B.cyl( 'city', tx, H, tz, 0.55, 0.55, 1.1, { segs: 8, tint: rand() < 0.5 ? [ 0.85, 0.85, 0.82 ] : [ 0.15, 0.15, 0.15 ], data: [ LAYER.PAINT, seed + k, 0.6, damage ] } );

				}

				this.stats.buildings ++;

			}

		}

	}

	// ---------------------------------------------------------------- props

	buildProps() {

		const { rand, colliders } = this;
		const { main, cross, play, extent } = STREET;

		// power poles along both main sidewalks, wires pole to pole, across the street and to the houses
		for ( const sz of [ - 1, 1 ] ) {

			let prev = null;
			for ( let x = - extent.x + 6; x < extent.x - 6; x += 24 + rand() * 8 ) {

				if ( Math.abs( x ) < cross.walk + 4 ) {

					prev = null;
					continue;

				}

				const z = sz * ( main.road + 0.7 );
				const tilt = rand() < 0.12 ? 0.05 + rand() * 0.12 : 0;
				const pole = powerPole( this.at( x, z ), x, z, { height: 8.5 + rand(), yaw: Math.PI / 2, tilt, seed: x + z, rand } );
				if ( this.inPlay( x, z ) ) colliders.addCylinder( x, z, 0.2, 0, 9, { tag: 'pole' } );
				if ( prev ) for ( let k = 0; k < 4; k ++ ) {

					if ( rand() < 0.15 ) continue; // cut by the fighting
					wire( this.at( ( x + prev.top.x ) / 2, z ), prev.anchors[ k ], pole.anchors[ k ], { sag: 0.5 + rand() * 0.8, seed: x } );

				}

				// service drops to the facades behind the pole
				const drops = 1 + Math.floor( rand() * 3 );
				for ( let k = 0; k < drops; k ++ ) {

					const fx = x + ( rand() - 0.5 ) * 16;
					const to = new Vector3( fx, 4.5 + rand() * 3.5, sz * ( main.walk - 0.05 ) );
					wire( this.at( ( x + fx ) / 2, z ), pole.anchors[ Math.floor( rand() * 4 ) ], to, { sag: 0.3 + rand() * 0.5, radius: 0.009, seed: fx } );

				}

				pole.x = x;
				if ( sz > 0 ) this.northPoles = ( this.northPoles || [] ).concat( [ pole ] );
				else if ( this.northPoles && rand() < 0.35 ) {

					// a cable across the street
					const other = this.northPoles.reduce( ( b, p ) => Math.abs( p.x - x ) < Math.abs( b.x - x ) ? p : b, this.northPoles[ 0 ] );
					if ( Math.abs( other.x - x ) < 10 ) wire( this.at( x, 0 ), pole.anchors[ 0 ], other.anchors[ 3 ], { sag: 0.9 + rand(), seed: x * 3 } );

				}

				prev = pole;

			}

		}

		// side street poles (fewer), and lamps on the main street
		for ( const sx of [ - 1, 1 ] ) {

			let prev = null;
			for ( let z = main.walk + 8; z < extent.z - 6; z += 26 + rand() * 10 ) {

				for ( const s of [ - 1, 1 ] ) {

					const x = sx * ( cross.road + 0.6 ), zz = s * z;
					if ( s !== sx ) continue;
					const pole = powerPole( this.at( x, zz ), x, zz, { height: 8 + rand(), yaw: 0, seed: x * 7 + zz, rand } );
					if ( this.inPlay( x, zz ) ) colliders.addCylinder( x, zz, 0.2, 0, 9, { tag: 'pole' } );
					if ( prev ) for ( let k = 0; k < 3; k ++ ) wire( this.at( x, zz ), prev.anchors[ k ], pole.anchors[ k ], { sag: 0.5 + rand() * 0.6, seed: zz } );
					prev = pole;

				}

			}

		}

		for ( let x = - 90; x < 90; x += 30 ) {

			if ( Math.abs( x ) < 12 ) continue;
			const sz = ( Math.round( x / 30 ) % 2 ) ? 1 : - 1;
			streetLamp( this.at( x, sz * 6 ), x + 3, sz * ( main.walk - 0.6 ), sz > 0 ? Math.PI : 0, { seed: x, broken: rand() < 0.3 } );

		}

		// wrecks: burnt cars on the road and pushed onto the sidewalks
		const cars = [];
		for ( let k = 0; k < 16; k ++ ) {

			const onMain = rand() < 0.65;
			let x, z, yaw;
			if ( onMain ) {

				x = ( rand() - 0.5 ) * 2 * ( play.x - 10 );
				if ( Math.abs( x ) < 9 ) continue;
				z = ( rand() < 0.5 ? - 1 : 1 ) * ( 1.5 + rand() * ( main.walk - 2 ) );
				yaw = ( rand() < 0.5 ? 0 : Math.PI ) + ( rand() - 0.5 ) * 0.7;

			} else {

				z = ( rand() < 0.5 ? - 1 : 1 ) * ( main.walk + 8 + rand() * ( play.z - main.walk - 14 ) );
				x = ( rand() < 0.5 ? - 1 : 1 ) * ( 1 + rand() * ( cross.walk - 2 ) );
				yaw = Math.PI / 2 + ( rand() < 0.5 ? 0 : Math.PI ) + ( rand() - 0.5 ) * 0.6;

			}

			if ( cars.some( ( c ) => Math.hypot( c.x - x, c.z - z ) < 5.5 ) ) continue;
			const burnt = rand() < 0.7;
			const box = car( this.at( x, z ), x, z, yaw, { rand, burnt, seed: k * 3.7 } );
			cars.push( { x, z } );
			colliders.addBox( box.center, box.half, box.yaw, { tag: 'car' } );
			if ( burnt && rand() < 0.3 ) this.fires.push( { position: new Vector3( x, 0.9, z ), size: 1.0, kind: 'car' } );

		}

		// heaps along the streets
		for ( let k = 0; k < 10; k ++ ) {

			const x = ( rand() - 0.5 ) * 2 * ( play.x - 6 ), z = ( rand() < 0.5 ? - 1 : 1 ) * ( main.road + 0.5 + rand() * 2.5 );
			if ( Math.abs( x ) < 9 || cars.some( ( c ) => Math.hypot( c.x - x, c.z - z ) < 4 ) ) continue;
			const heap = rubbleHeap( this.at( x, z ), x, z, 1.2 + rand() * 1.6, 0.6 + rand() * 0.8, { rand, seed: k * 5.1 } );
			if ( heap.h > 0.7 ) colliders.addCylinder( heap.x, heap.z, heap.r * 0.6, 0, heap.h, { tag: 'rubble' } );

		}

		// debris everywhere on the streets of the play area
		for ( let x = - play.x; x < play.x; x += CHUNK / 2 ) {

			for ( const [ z0, z1 ] of [ [ - main.walk, main.walk ] ] ) scatterDebris( this.at( x + 10, 0 ), x, x + CHUNK / 2, z0, z1, 110, { rand, seed: x } );

		}

		for ( let z = - play.z; z < play.z; z += CHUNK / 2 ) {

			if ( Math.abs( z ) < main.walk + 2 ) continue;
			scatterDebris( this.at( 0, z + 10 ), - cross.walk, cross.walk, z, z + CHUNK / 2, 80, { rand, seed: z + 1000 } );

		}

		// the ISOF position at the junction: sandbags and jersey barriers
		const sb = [ [ 9.5, - 2.6, 0, 4.5 ], [ 7.4, - 4.8, Math.PI / 2, 3.2 ] ];
		for ( const [ x, z, yaw, len ] of sb ) {

			const b = sandbags( this.at( x, z ), x, z, yaw, len, 6, { rand, seed: x + z } );
			colliders.addBox( b.center, b.half, b.yaw, { tag: 'sandbags' } );

		}

		for ( const [ x, z, yaw ] of [ [ - 9, 2.5, 0.2 ], [ - 9.4, - 1.2, - 0.15 ] ] ) {

			const b = jersey( this.at( x, z ), x, z, yaw + Math.PI / 2, { seed: x * z } );
			colliders.addBox( b.center, b.half, b.yaw, { tag: 'barrier' } );

		}

		// barricades closing the streets at the edge of the play area: T-walls, a heap, a wreck
		const barricade = ( alongX, at, half ) => {

			for ( let o = - half; o <= half; o += 1.22 ) {

				const x = alongX ? at : o, z = alongX ? o : at;
				const tilt = rand() < 0.15 ? ( rand() - 0.5 ) * 0.15 : 0;
				const b = tWall( this.at( x, z ), x, z, alongX ? Math.PI / 2 : 0, { seed: o * 3 + at, tilt } );
				colliders.addBox( b.center, b.half, b.yaw, { tag: 'barricade' } );

			}

			const s = Math.sign( at );
			const hx = alongX ? at - s * 4 : ( rand() - 0.5 ) * 4, hz = alongX ? ( rand() - 0.5 ) * 6 : at - s * 4;
			rubbleHeap( this.at( hx, hz ), hx, hz, 2.5, 1.4, { rand, seed: at } );
			colliders.addCylinder( hx, hz, 1.6, 0, 1.4, { tag: 'rubble' } );

		};

		barricade( true, play.x, main.walk );
		barricade( true, - play.x, main.walk );
		barricade( false, play.z, cross.walk );
		barricade( false, - play.z, cross.walk );

	}

	// invisible walls around the play area (the barricades close the streets, buildings the rest)
	buildBoundary() {

		const { play } = STREET;
		const c = this.colliders;
		const h = 30;
		c.addBox( new Vector3( play.x + PLAY_PAD, h / 2, 0 ), new Vector3( 0.5, h / 2, play.z + 30 ), 0, { tag: 'bounds' } );
		c.addBox( new Vector3( - play.x - PLAY_PAD, h / 2, 0 ), new Vector3( 0.5, h / 2, play.z + 30 ), 0, { tag: 'bounds' } );
		c.addBox( new Vector3( 0, h / 2, play.z + PLAY_PAD ), new Vector3( play.x + 30, h / 2, 0.5 ), 0, { tag: 'bounds' } );
		c.addBox( new Vector3( 0, h / 2, - play.z - PLAY_PAD ), new Vector3( play.x + 30, h / 2, 0.5 ), 0, { tag: 'bounds' } );

	}

	// ---------------------------------------------------------------- meshes

	finish() {

		const { city, window: win } = this.materials;
		for ( const B of [ ...this.chunks.values(), ...this.farChunks.values() ] ) {

			for ( const [ key, material ] of [ [ 'city', city ], [ 'window', win ], [ 'wire', this.materials.wire ] ] ) {

				const batch = B.batches[ key ];
				if ( ! batch || batch.vcount === 0 ) continue;
				const mesh = new Mesh( batch.build(), material );
				mesh.castShadow = key === 'city';
				mesh.receiveShadow = true;
				mesh.name = 'city-' + key;
				this.group.add( mesh );
				this.stats.triangles += batch.triangles;
				this.stats.meshes ++;

			}

		}

		this.chunks.clear();
		this.farChunks.clear();
		useStaticVelocity( this.group );

	}

}
