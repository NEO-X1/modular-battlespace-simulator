import { Group, Mesh, Vector2, Vector3 } from '../engine/index.js';
import { triangulateShape } from '../engine/math/ShapeUtils.js';
import { Builder, Part } from './GeoBuilder.js';
import { mulberry32 } from '../util/Noise.js';
import { CityDetails } from './CityDetails.js';
import { LAYER } from './CityMaterial.js';
import { BuildingBuilder, makeBuildingSpec } from './Building.js';
import { rubbleHeap } from './Props.js';
import { useStaticVelocity } from '../post/CameraVelocity.js';

// East Mosul (Al-Zuhur / Al-Muthanna) from OpenStreetMap: the real street network (tools/fetch-osm.mjs,
// © OpenStreetMap contributors, ODbL) with the city grown along it the way these districts are built:
//
//  - unmarked roads follow the mapped centreline at their real (or class) width
//  - plots are laid out along both sides of every street, facing it: walled houses (a paved front
//    yard behind a wall with a gate, a one to three storey concrete / stone-clad / plastered house with a
//    flat roof, parapets, water tanks), shops along the main roads (two to four storeys, shutters on
//    the ground floor), empty walled plots, houses destroyed in the fighting; the plots that don't front
//    a street fill the inside of the deeper blocks
//  - the buildings OSM maps are extruded from their real outlines
//  - an occupancy grid (1 m) keeps plots off the streets and off each other
//
// Detail: buildings within `detailRadius` of the centre get full facades (windows, balconies, shops,
// roof clutter: Building.js); farther ones are boxes whose window grid the shader draws (LAYER.FACADE).
//
// Gameplay outputs: `graph` (street network for Traffic: nodes { id, x, z, out } and edge widths),
// `lots` (every plot: centre, size, front direction, kind, building), `emptyLots`, `structures` (every
// building's footprint for collateral damage, roof dressing), `fires`. Plot frame: centre (x, z), f =
// along the street, n = into the plot (away from the street); u across, v deep; the front edge is v = -d / 2.

const CHUNK = 192;
const RANK = { trunk: 6, primary: 5, secondary: 4, tertiary: 3, trunk_link: 2, primary_link: 2, secondary_link: 2, tertiary_link: 2, residential: 1, unclassified: 1, living_street: 1, service: 0, pedestrian: 0, track: 0 };
const MAJOR = new Set( [ 'trunk', 'primary', 'secondary' ] );

export class OsmCity {

	static async load( url ) {

		const r = await fetch( url );
		if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
		return r.json();

	}

	// detailRadius: full detail (frames, grilles, AC units, shell holes); mediumRadius: the same house shapes
	// with recessed windows, doors, balconies, shop fronts, parapets, a stair tower, tanks and dishes on the roof;
	// beyond: boxes with the shader's window grid
	// look: the theatre's look (Theatres.js: styles weights, tint on the walls, ground tint), optional
	constructor( { scene, materials, map, rand, detailRadius = 320, mediumRadius = 950, look = null } ) {

		this.scene = scene;
		this.materials = materials;
		this.map = map;
		this.rand = rand;
		this.look = look;
		this.detailRadius = detailRadius;
		this.mediumRadius = mediumRadius;
		this.half = map.half;
		this.N = Math.ceil( map.half * 2 );
		this.grid = new Uint8Array( this.N * this.N );
		this.group = new Group();
		this.group.name = 'city';
		this.chunks = new Map();
		this.lots = [];
		this.emptyLots = [];
		this.structures = [];
		this.entrances = [];
		this.fires = [];
		this.segments = [];
		this.stats = { buildings: 0, lots: 0, triangles: 0, meshes: 0 };

		this.buildGraph();
		this.buildRoads();
		this.buildOsmBuildings();
		this.layOutPlots();
		this.fillBlocks();
		this.buildPlots();
		this.buildGround();
		this.details = new CityDetails( this );
		this.finish();
		scene.add( this.group );

	}

	// the theatre's wall colour over a tint
	tint( t ) {

		const k = this.look && this.look.tint;
		return k ? [ t[ 0 ] * k[ 0 ], t[ 1 ] * k[ 1 ], t[ 2 ] * k[ 2 ] ] : t;

	}

	// a detailed building's style, by the theatre's weights (East Mosul's mix by default)
	pickStyle( rand ) {

		const w = ( this.look && this.look.styles ) || { stone: 0.35, plaster: 0.25, concrete: 0.4 };
		let u = rand() * ( w.stone + w.plaster + w.concrete );
		if ( ( u -= w.stone ) < 0 ) return 'stone';
		if ( ( u -= w.plaster ) < 0 ) return 'plaster';
		return 'concrete';

	}

	at( x, z ) {

		const k = Math.floor( x / CHUNK ) + ',' + Math.floor( z / CHUNK );
		let b = this.chunks.get( k );
		if ( ! b ) {

			b = new Builder();
			this.chunks.set( k, b );

		}

		return b;

	}

	// ---------------------------------------------------------------- occupancy grid

	cell( x, z ) {

		const i = Math.floor( x + this.half ), j = Math.floor( z + this.half );
		if ( i < 0 || j < 0 || i >= this.N || j >= this.N ) return - 1;
		return j * this.N + i;

	}

	// oriented rectangle: centre, half sizes along f and n
	stampRect( cx, cz, f, n, hu, hv, val ) {

		const r = Math.hypot( hu, hv ) + 1;
		for ( let z = Math.floor( cz - r ); z <= cz + r; z ++ ) for ( let x = Math.floor( cx - r ); x <= cx + r; x ++ ) {

			const dx = x + 0.5 - cx, dz = z + 0.5 - cz;
			if ( Math.abs( dx * f.x + dz * f.z ) <= hu && Math.abs( dx * n.x + dz * n.z ) <= hv ) {

				const c = this.cell( x, z );
				if ( c >= 0 ) this.grid[ c ] = Math.max( this.grid[ c ], val );

			}

		}

	}

	// share of the rectangle's cells that are free
	freeShare( cx, cz, f, n, hu, hv ) {

		let free = 0, all = 0;
		for ( let v = - hv + 0.5; v < hv; v += 1 ) for ( let u = - hu + 0.5; u < hu; u += 1 ) {

			const c = this.cell( cx + f.x * u + n.x * v, cz + f.z * u + n.z * v );
			all ++;
			if ( c >= 0 && this.grid[ c ] === 0 ) free ++;

		}

		return all ? free / all : 0;

	}

	// ---------------------------------------------------------------- streets

	buildGraph() {

		const nodes = new Map(), widths = new Map();
		for ( const r of this.map.roads ) {

			if ( r.cls === 'pedestrian' || r.cls === 'track' ) continue;
			for ( let i = 0; i < r.pts.length; i ++ ) {

				const id = r.nodes[ i ];
				if ( ! nodes.has( id ) ) nodes.set( id, { id, x: r.pts[ i ][ 0 ], z: r.pts[ i ][ 1 ], out: [] } );

			}

			for ( let i = 0; i + 1 < r.pts.length; i ++ ) {

				const a = nodes.get( r.nodes[ i ] ), b = nodes.get( r.nodes[ i + 1 ] );
				if ( a === b || a.out.includes( b ) ) continue;
				a.out.push( b );
				b.out.push( a );
				widths.set( a.id + '-' + b.id, r.width );
				widths.set( b.id + '-' + a.id, r.width );

			}

		}

		this.graph = { nodes, widths, width: ( a, b ) => widths.get( a.id + '-' + b.id ) || 7 };

	}

	// one ribbon per way (mitred joints), the corridor stamped into the grid
	buildRoads() {

		const roads = [ ...this.map.roads ].sort( ( a, b ) => ( RANK[ a.cls ] ?? 0 ) - ( RANK[ b.cls ] ?? 0 ) );
		roads.forEach( ( r, wi ) => {

			const P = r.pts, hw = r.width / 2;
			if ( P.length < 2 ) return;
			const y = 0.012 + ( RANK[ r.cls ] ?? 0 ) * 0.004 + ( wi % 4 ) * 0.0006;
			const layer = r.cls === 'track' ? LAYER.DIRT : r.cls === 'pedestrian' ? LAYER.PAVEMENT : LAYER.ASPHALT;
			// per vertex offset direction (mitre, limited)
			const off = [];
			for ( let i = 0; i < P.length; i ++ ) {

				const a = P[ Math.max( 0, i - 1 ) ], b = P[ Math.min( P.length - 1, i + 1 ) ];
				let dx = b[ 0 ] - a[ 0 ], dz = b[ 1 ] - a[ 1 ];
				const l = Math.hypot( dx, dz ) || 1;
				dx /= l; dz /= l;
				let k = 1;
				if ( i > 0 && i < P.length - 1 ) {

					const ax = P[ i ][ 0 ] - P[ i - 1 ][ 0 ], az = P[ i ][ 1 ] - P[ i - 1 ][ 1 ], al = Math.hypot( ax, az ) || 1;
					const cos = ( ax / al ) * dx + ( az / al ) * dz;
					k = 1 / Math.max( 0.5, Math.sqrt( ( 1 + cos ) / 2 ) );

				}

				off.push( [ - dz * k, dx * k ] );

			}

			// split the ribbon into chunk-sized runs (culling)
			let run = null, along = 0, runStart = 0;
			const flush = () => {

				if ( ! run || run.length < 2 ) return;
				const pos = [], nrm = [], uv = [], idx = [];
				run.forEach( ( q, k ) => {

					pos.push( q.x - q.ox * hw, y, q.z - q.oz * hw, q.x + q.ox * hw, y, q.z + q.oz * hw );
					nrm.push( 0, 1, 0, 0, 1, 0 );
					uv.push( - hw, q.s, hw, q.s );
					if ( k ) {

						const b = ( k - 1 ) * 2;
						idx.push( b, b + 2, b + 1, b + 1, b + 2, b + 3 );

					}

				} );
				const mid = run[ Math.floor( run.length / 2 ) ];
				// Red interpolates how far the ribbon is from a junction. Use the
				// green channel for the neutral asphalt tint on those ribbons.
				const tint = layer === LAYER.ASPHALT ? ( x, y, z, i ) => [ run[ i >> 1 ].junction ? 0 : 1, 0.95, 0.95 ] : [ 0.95, 0.95, 0.95 ];
				this.at( mid.x, mid.z ).part( 'city', windFix( new Part( pos, nrm, uv, idx ) ), 0, 0, 0, { tint, data: [ layer, 3.1 + wi * 0.01, 0, - hw ] } );

			};

			for ( let i = 0; i < P.length; i ++ ) {

				if ( i ) along += Math.hypot( P[ i ][ 0 ] - P[ i - 1 ][ 0 ], P[ i ][ 1 ] - P[ i - 1 ][ 1 ] );
				const q = { x: P[ i ][ 0 ], z: P[ i ][ 1 ], ox: off[ i ][ 0 ], oz: off[ i ][ 1 ], s: along, junction: this.graph.nodes.get( r.nodes?.[ i ] )?.out.length > 2 };
				if ( ! run ) {

					run = [ q ];
					runStart = along;

				} else {

					// Add transition vertices only near junctions on long segments.
					const a = run[ run.length - 1 ], len = q.s - a.s;
					const lead = Math.max( hw * 1.6, 7 );
					const insert = t => run.push( {
						x: a.x + ( q.x - a.x ) * t, z: a.z + ( q.z - a.z ) * t,
						ox: a.ox + ( q.ox - a.ox ) * t, oz: a.oz + ( q.oz - a.oz ) * t, s: a.s + len * t,
					} );
					if ( a.junction && len > lead ) insert( Math.min( lead / len, 0.5 ) );
					if ( q.junction && len > lead && ( ! a.junction || len > 2 * lead ) ) insert( Math.max( 1 - lead / len, 0.5 ) );
					run.push( q );
					if ( along - runStart > 120 ) {

						flush();
						run = [ q ];
						runStart = along;

					}

				}

			}

			flush();
			// corridor (+ pavement / verge) into the grid; segments for orientation lookups
			for ( let i = 0; i + 1 < P.length; i ++ ) {

				const ax = P[ i ][ 0 ], az = P[ i ][ 1 ], bx = P[ i + 1 ][ 0 ], bz = P[ i + 1 ][ 1 ];
				const L = Math.hypot( bx - ax, bz - az );
				if ( L < 0.01 ) continue;
				const f = { x: ( bx - ax ) / L, z: ( bz - az ) / L }, n = { x: - f.z, z: f.x };
				const pad = MAJOR.has( r.cls ) ? 3 : 1.2;
				this.stampRect( ( ax + bx ) / 2, ( az + bz ) / 2, f, n, L / 2 + hw * 0.6, hw + pad, 3 );
				this.segments.push( { ax, az, bx, bz, f, n, L, hw, cls: r.cls, road: r } );

			}

		} );

	}

	// ---------------------------------------------------------------- mapped buildings

	buildOsmBuildings() {

		const { rand } = this;
		for ( const b of this.map.buildings ) {

			const P = b.pts;
			if ( P.length < 3 ) continue;
			let cx = 0, cz = 0, minx = Infinity, maxx = - Infinity, minz = Infinity, maxz = - Infinity;
			for ( const p of P ) {

				cx += p[ 0 ] / P.length; cz += p[ 1 ] / P.length;
				minx = Math.min( minx, p[ 0 ] ); maxx = Math.max( maxx, p[ 0 ] ); minz = Math.min( minz, p[ 1 ] ); maxz = Math.max( maxz, p[ 1 ] );

			}

			if ( Math.abs( cx ) > this.half - 20 || Math.abs( cz ) > this.half - 20 ) continue;
			const area = ( maxx - minx ) * ( maxz - minz );
			const floors = b.levels || ( area > 900 ? 1 + Math.floor( rand() * 2 ) : 1 + Math.floor( rand() * 2.6 ) );
			const H = floors * 3.3 + 0.3;
			// stamp the outline (point in polygon over its box)
			for ( let z = Math.floor( minz ) - 1; z <= maxz + 1; z ++ ) for ( let x = Math.floor( minx ) - 1; x <= maxx + 1; x ++ ) {

				if ( this.inside( P, x + 0.5, z + 0.5 ) || this.nearPoly( P, x + 0.5, z + 0.5, 1.5 ) ) {

					const c = this.cell( x, z );
					if ( c >= 0 ) this.grid[ c ] = 2;

				}

			}

			this.extrude( P, H, { tint: this.tint( pickTint( rand ) ), seed: Math.floor( rand() * 1000 ) + 0.5, damage: Math.min( 1, rand() * 0.9 ) } );
			this.structures.push( { x: ( minx + maxx ) / 2, z: ( minz + maxz ) / 2, hu: ( maxx - minx ) / 2, hv: ( maxz - minz ) / 2, f: { x: 1, z: 0 }, n: { x: 0, z: 1 }, h: H, osm: true, outline: P } );
			this.stats.buildings ++;

		}

	}

	inside( P, x, z ) {

		let c = false;
		for ( let i = 0, j = P.length - 1; i < P.length; j = i ++ ) {

			const xi = P[ i ][ 0 ], zi = P[ i ][ 1 ], xj = P[ j ][ 0 ], zj = P[ j ][ 1 ];
			if ( ( zi > z ) !== ( zj > z ) && x < ( xj - xi ) * ( z - zi ) / ( zj - zi ) + xi ) c = ! c;

		}

		return c;

	}

	nearPoly( P, x, z, r ) {

		for ( let i = 0, j = P.length - 1; i < P.length; j = i ++ ) {

			const ax = P[ j ][ 0 ], az = P[ j ][ 1 ], bx = P[ i ][ 0 ], bz = P[ i ][ 1 ];
			const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
			const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( z - az ) * dz ) / l2 ) );
			if ( Math.hypot( x - ax - dx * t, z - az - dz * t ) < r ) return true;

		}

		return false;

	}

	// walls (window grid from the shader), a parapet, a flat roof
	extrude( P, H, { tint, seed, damage } ) {

		let cx = 0, cz = 0;
		for ( const p of P ) {

			cx += p[ 0 ] / P.length;
			cz += p[ 1 ] / P.length;

		}

		const B = this.at( cx, cz );
		const ccw = signedArea( P ) > 0;
		const pos = [], nrm = [], uv = [], idx = [];
		const wall = ( y0, y1, inset ) => {

			for ( let i = 0; i < P.length; i ++ ) {

				const a = P[ i ], b = P[ ( i + 1 ) % P.length ];
				let nx = b[ 1 ] - a[ 1 ], nz = - ( b[ 0 ] - a[ 0 ] );
				const l = Math.hypot( nx, nz ) || 1;
				nx /= l; nz /= l;
				if ( ! ccw ) {

					nx = - nx; nz = - nz;

				}

				const ix = - nx * inset, iz = - nz * inset;
				if ( inset ) {

					const c = pos.length / 3;
					pos.push( a[ 0 ], y1, a[ 1 ], b[ 0 ], y1, b[ 1 ], b[ 0 ] + ix, y1, b[ 1 ] + iz, a[ 0 ] + ix, y1, a[ 1 ] + iz );
					for ( let k = 0; k < 4; k ++ ) nrm.push( 0, 1, 0 );
					uv.push( 0, 0, l, 0, l, inset, 0, inset );
					idx.push( c, c + 1, c + 2, c, c + 2, c + 3 );

				}
				const o = pos.length / 3;
				pos.push( a[ 0 ] + ix, y0, a[ 1 ] + iz, b[ 0 ] + ix, y0, b[ 1 ] + iz, b[ 0 ] + ix, y1, b[ 1 ] + iz, a[ 0 ] + ix, y1, a[ 1 ] + iz );
				for ( let k = 0; k < 4; k ++ ) nrm.push( nx * ( inset ? - 1 : 1 ), 0, nz * ( inset ? - 1 : 1 ) );
				uv.push( 0, 0, l, 0, l, y1 - y0, 0, y1 - y0 );
				// outward facing (inner parapet faces flipped)
				if ( inset ) idx.push( o, o + 2, o + 1, o, o + 3, o + 2 );
				else idx.push( o, o + 1, o + 2, o, o + 2, o + 3 );

			}

		};

		wall( 0, H + 0.9, 0 );
		wall( H, H + 0.9, 0.22 );
		const fixW = new Part( pos, nrm, uv, idx );
		B.part( 'city', windFix( fixW ), 0, 0, 0, { tint, data: [ LAYER.FACADE, seed, 0.7, damage ] } );
		// roof and parapet top
		const contour = P.map( ( p ) => new Vector2( p[ 0 ], p[ 1 ] ) );
		const tris = triangulateShape( contour.slice() );
		const rp = [], rn = [], ru = [], ri = [];
		for ( const p of P ) {

			rp.push( p[ 0 ], H, p[ 1 ] );
			rn.push( 0, 1, 0 );
			ru.push( p[ 0 ], p[ 1 ] );

		}

		for ( const t of tris ) ri.push( t[ 0 ], t[ 1 ], t[ 2 ] );
		B.part( 'city', windFix( new Part( rp, rn, ru, ri ) ), 0, 0, 0, { tint: this.tint( [ 0.62, 0.6, 0.56 ] ), data: [ LAYER.CONCRETE, seed + 2, 0.7, damage ] } );

	}

	// ---------------------------------------------------------------- plots

	// try a plot of frontage w on side `side` of a segment at distance t; returns the plot or null
	tryPlot( seg, side, t, w, depths, gap, kind ) {

		const n = { x: seg.n.x * side, z: seg.n.z * side };
		for ( const d of depths ) {

			const front = seg.hw + gap;
			const cx = seg.ax + seg.f.x * ( t + w / 2 ) + n.x * ( front + d / 2 );
			const cz = seg.az + seg.f.z * ( t + w / 2 ) + n.z * ( front + d / 2 );
			if ( Math.abs( cx ) > this.half - 15 || Math.abs( cz ) > this.half - 15 ) return null;
			if ( this.freeShare( cx, cz, seg.f, n, w / 2, d / 2 ) > 0.97 ) {

				this.stampRect( cx, cz, seg.f, n, w / 2, d / 2, 1 );
				return { x: cx, z: cz, w, d, f: { ...seg.f }, n, kind, street: seg.cls, segment: seg, major: MAJOR.has( seg.cls ) };

			}

		}

		return null;

	}

	layOutPlots() {

		const { rand } = this;
		const fr = ( a, b ) => a + ( b - a ) * rand();
		// main roads first: their frontage is shops
		const segs = [ ...this.segments ].sort( ( a, b ) => ( RANK[ b.cls ] ?? 0 ) - ( RANK[ a.cls ] ?? 0 ) );
		for ( const seg of segs ) {

			if ( seg.cls.endsWith( '_link' ) || seg.cls === 'service' ) continue;
			const major = MAJOR.has( seg.cls );
			for ( const side of [ - 1, 1 ] ) {

				let t = 1;
				while ( t < seg.L - 5 ) {

					const w = Math.min( seg.L - t, major ? fr( 7, 12 ) : fr( 9.5, 15 ) );
					if ( w < 5 ) break;
					const p = this.tryPlot( seg, side, t, w, major ? [ 18, 14, 10 ] : [ 22, 19, 16, 13, 10 ], major ? 3 : 1.2, major ? 'shop' : 'house' );
					if ( p ) {

						this.lots.push( p );
						t += w + ( rand() < 0.04 ? 3 : 0.05 );

					} else t += 2.5;

				}

			}

		}

	}

	// plots inside deep blocks that don't front a street (reached through lanes and other plots)
	fillBlocks() {

		const { rand } = this;
		const fr = ( a, b ) => a + ( b - a ) * rand();
		// a coarse lookup of the segments
		const hash = new Map();
		for ( const s of this.segments ) {

			const k = Math.floor( ( s.ax + s.bx ) / 2 / 60 ) + ',' + Math.floor( ( s.az + s.bz ) / 2 / 60 );
			if ( ! hash.has( k ) ) hash.set( k, [] );
			hash.get( k ).push( s );

		}

		const nearestSeg = ( x, z ) => {

			let best = null, bd = Infinity;
			const i0 = Math.floor( x / 60 ), j0 = Math.floor( z / 60 );
			for ( let j = j0 - 1; j <= j0 + 1; j ++ ) for ( let i = i0 - 1; i <= i0 + 1; i ++ ) for ( const s of hash.get( i + ',' + j ) || [] ) {

				const t = Math.max( 0, Math.min( s.L, ( x - s.ax ) * s.f.x + ( z - s.az ) * s.f.z ) );
				const d = Math.hypot( x - s.ax - s.f.x * t, z - s.az - s.f.z * t );
				if ( d < bd ) {

					bd = d;
					best = s;

				}

			}

			return best && bd < 90 ? best : null;

		};

		const H = this.half - 30;
		for ( let z = - H; z < H; z += 9 ) for ( let x = - H; x < H; x += 9 ) {

			const c = this.cell( x, z );
			if ( c < 0 || this.grid[ c ] ) continue;
			const s = nearestSeg( x, z );
			if ( ! s ) continue;
			// facing the street it is nearest to
			const side = ( x - s.ax ) * s.n.x + ( z - s.az ) * s.n.z > 0 ? 1 : - 1;
			const n = { x: s.n.x * side, z: s.n.z * side };
			for ( const [ w, d ] of [ [ fr( 10, 14 ), fr( 14, 20 ) ], [ fr( 8, 11 ), fr( 10, 13 ) ] ] ) {

				if ( this.freeShare( x, z, s.f, n, w / 2, d / 2 ) > 0.97 ) {

					this.stampRect( x, z, s.f, n, w / 2, d / 2, 1 );
					this.lots.push( { x, z, w, d, f: { ...s.f }, n, kind: 'house', street: null, inner: true } );
					break;

				}

			}

		}

	}

	// ---------------------------------------------------------------- buildings on the plots

	// plot-local point (u across, v deep; -0.5 .. 0.5) -> world
	lotPoint( l, u, v ) {

		return [ l.x + l.f.x * u * l.w + l.n.x * v * l.d, l.z + l.f.z * u * l.w + l.n.z * v * l.d ];

	}

	buildPlots() {

		const { rand } = this;
		const fr = ( a, b ) => a + ( b - a ) * rand();
		for ( const l of this.lots ) {

			const r = Math.hypot( l.x, l.z );
			// the fighting: some plots hit hard, most damaged a little
			const damage = Math.min( 1, Math.max( 0, fr( - 0.1, 0.55 ) + ( rand() < 0.12 ? 0.45 : 0 ) ) );
			if ( l.kind === 'house' && rand() < 0.07 ) l.kind = 'empty';
			else if ( rand() < 0.035 ) l.kind = 'ruin';
			const ry = Math.atan2( - l.n.x, - l.n.z );
			const detail = r < this.detailRadius;
			const medium = ! detail && r < this.mediumRadius;
			if ( l.kind === 'empty' ) {

				this.compoundWall( l, 0, fr( 1.6, 2.4 ), rand() < 0.5 );
				this.emptyLots.push( l );
				continue;

			}

			if ( l.kind === 'ruin' ) {

				const B = this.at( l.x, l.z );
				const heap = rubbleHeap( B, l.x, l.z, Math.min( l.w, l.d ) * 0.42, fr( 1.4, 3.2 ), { rand, seed: l.x + l.z } );
				void heap;
				this.compoundWall( l, 0, fr( 0.6, 1.8 ), false );
				if ( rand() < 0.4 ) this.fires.push( { position: new Vector3( l.x, 1.2, l.z ), size: 0.6, kind: 'heap' } );
				this.structures.push( { x: l.x, z: l.z, hu: l.w / 2, hv: l.d / 2, f: l.f, n: l.n, h: 2, ruin: true } );
				continue;

			}

			const shop = l.kind === 'shop';
			const yard = shop ? 0 : Math.min( l.d * 0.3, fr( 3, 6 ) );
			const bw = l.w - ( shop ? 0.2 : 0.4 ), bd = l.d - yard - 0.4;
			const floors = shop ? 2 + Math.floor( rand() * 3 ) : rand() < 0.22 ? 1 : rand() < 0.85 ? 2 : 3;
			// the building's front-left corner (Building.js frame: x along the front, front facing +z)
			const fx = l.x + l.n.x * ( - l.d / 2 + yard + 0.2 ), fz = l.z + l.n.z * ( - l.d / 2 + yard + 0.2 );
			const ox = fx - l.f.x * 0, oz = fz - l.f.z * 0;
			const xdir = { x: Math.cos( ry ), z: - Math.sin( ry ) };
			const B = this.at( l.x, l.z );
			let H, roofObs;
			const obs = this._roofObs = medium || ! detail ? [] : null; // what stands on the roof (world x, z, r)
			if ( detail || medium ) {

				const spec = makeBuildingSpec( rand, {
					w: bw, d: bd, floors, detail: detail ? 1 : 0, shops: shop, damage,
					sides: [ 'street', 'blank', rand() < 0.4 ? 'plain' : 'blank', 'blank' ],
					style: this.pickStyle( rand ),
				} );
				spec.tint = this.tint( spec.tint );
				spec.trimTint = this.tint( spec.trimTint );
				spec.roofTint = this.tint( [ 0.62, 0.6, 0.56 ] );
				spec.fh0 = shop ? 4.0 : 3.3;
				spec.balconies = shop ? 0.4 : 0.15;
				spec.collapse = null;
				B.pushAt( ox - xdir.x * bw / 2, 0, oz - xdir.z * bw / 2, ry );
				const out = new BuildingBuilder( B ).build( spec, rand );
				if ( out.entrance !== undefined ) {

					const offset = out.entrance - bw / 2;
					const x = ox + xdir.x * offset, z = oz + xdir.z * offset;
					const path = ( along, depth ) => ( { x: x + xdir.x * along + l.n.x * depth, z: z + xdir.z * along + l.n.z * depth } );
					const end = offset > 0 ? -1 : 1;
					this.entrances.push( [ path( end * bw * 0.42, -1.2 ), path( 0, -1.2 ), path( 0, 0.32 ) ] );

				}
				H = out.height;
				roofObs = out.roofObs;
				if ( medium ) this.roofClutter( B, bw, bd, H, spec, damage );
				B.pop();

			} else {

				H = ( shop ? 4.0 : 3.3 ) + ( floors - 1 ) * 3.25;
				const cx = fx + l.n.x * bd / 2, cz = fz + l.n.z * bd / 2;
				const tint = this.tint( pickTint( rand ) ), seed = Math.floor( rand() * 1000 ) + 0.5;
				const pd = [ LAYER.FACADE, seed, 0.7, damage ];
				B.box( 'city', cx, H / 2, cz, bw, H, bd, { ry, tint, data: pd, skip: 8, grain: 0, topData: [ LAYER.ROOF, seed, bw, bd ] } );
				// parapet, stair house, tanks
				const par = ( u, v, sx, sz ) => B.box( 'city', cx + xdir.x * u + l.n.x * v, H + 0.45, cz + xdir.z * u + l.n.z * v, sx, 0.9, sz, { ry, tint, data: pd, skip: 8 } );
				par( 0, - bd / 2 + 0.1, bw, 0.2 );
				par( 0, bd / 2 - 0.1, bw, 0.2 );
				par( - bw / 2 + 0.1, 0, 0.2, bd - 0.4 );
				par( bw / 2 - 0.1, 0, 0.2, bd - 0.4 );
				if ( rand() < 0.7 ) {

					const layout = mulberry32( seed * 31 );
					const w = layout() < 0.3 ? 3.6 : 2.6;
					const u = ( layout() - 0.5 ) * Math.max( 0, bw - w - 1.3 ), v = ( layout() - 0.4 ) * ( bd - 4.2 ) * 0.8;
					const x = cx + xdir.x * u + l.n.x * v, z = cz + xdir.z * u + l.n.z * v;
					obs.push( { x, z, r: Math.hypot( w, 3 ) / 2 } );
					B.box( 'city', x, H + 1.3, z, w, 2.6, 3, { ry, tint, data: [ LAYER.CAST, seed + 1, 0.7, damage ], skip: 8 } );
					B.box( 'city', x, H + 2.67, z, w + 0.2, 0.14, 3.2, { ry, tint: this.tint( [ 0.8, 0.76, 0.71 ] ), data: [ LAYER.CONCRETE, seed, 0.5, damage ], skip: 8 } );

				}
				for ( let k = 0, nt = Math.floor( rand() * 3 ); k < nt; k ++ ) {

					const u = fr( - bw / 3, bw / 3 ), v = fr( - bd / 3, bd / 3 ), tx = cx + xdir.x * u + l.n.x * v, tz = cz + xdir.z * u + l.n.z * v;
					const tank = rand() < 0.5 ? [ 0.85, 0.85, 0.82 ] : [ 0.15, 0.15, 0.15 ];
					if ( obs.some( o => Math.hypot( tx - o.x, tz - o.z ) < o.r + 0.55 ) ) continue;
					obs.push( { x: tx, z: tz, r: 1 } );
					B.cyl( 'city', tx, H, tz, 0.55, 0.55, 1.1, { segs: 8, tint: tank, data: [ LAYER.PAINT, seed + k, 0.6, damage ] } );

				}

			}

			this._roofObs = null;
			if ( ! shop ) this.compoundWall( l, yard, fr( 1.8, 2.4 ), true );
			this.stats.buildings ++;
			l.height = H;
			l.yard = yard;
			l.floors = floors;
			const bc = { x: fx + l.n.x * bd / 2, z: fz + l.n.z * bd / 2 };
			this.structures.push( { x: bc.x, z: bc.z, hu: bw / 2, hv: bd / 2, f: l.f, n: l.n, h: H, lot: l, obs, roofObs: roofObs || obs } );
			if ( detail && damage > 0.7 && rand() < 0.15 ) {

				const p = this.lotPoint( l, fr( - 0.3, 0.3 ), - 0.5 + ( yard + 0.3 ) / l.d );
				this.fires.push( { position: new Vector3( p[ 0 ], 3.3 + 1.6, p[ 1 ] ), size: 1.1, kind: 'window', normal: new Vector3( - l.n.x, 0, - l.n.z ) } );

			}

		}

		this.stats.lots = this.lots.length;

	}

	// on a medium-detail roof (building frame: x along the front 0..w, z 0 front .. -d back): the stair tower
	// with its door, water tanks on steel stands, satellite dishes
	// a rooftop obstacle (building-local point -> world), for placing people up there
	roofObs( B, x, y, z, r ) {

		if ( ! this._roofObs ) return;
		const p = B.toWorld( x, y, z );
		this._roofObs.push( { x: p.x, z: p.z, r } );

	}

	roofClutter( B, w, d, H, spec, damage ) {

		const { rand } = this;
		const fr = ( a, b ) => a + ( b - a ) * rand();
		const tint = spec.tint, wall = [ spec.layer, spec.seed, spec.grime, damage ];
		if ( w > 5 && d > 5 && rand() < 0.85 ) {

			const sx = fr( 0.6, Math.max( 0.7, w - 3.4 ) ), sz = - fr( 0.6, Math.max( 0.7, d - 3.6 ) ) - 3;
			B.box( 'city', sx + 1.4, H + 1.3, sz + 1.5, 2.8, 2.6, 3, { tint, data: wall } );
			this.roofObs( B, sx + 1.4, H, sz + 1.5, 2.2 );
			B.box( 'city', sx + 1.4, H + 2.66, sz + 1.5, 3.0, 0.14, 3.2, { tint: this.tint( [ 0.62, 0.6, 0.56 ] ), data: [ LAYER.CONCRETE, spec.seed + 2, 0.7, damage ] } );
			B.box( 'city', sx + 1.4, H + 1.05, sz + 3.02, 0.95, 2.05, 0.05, { tint: [ 0.3, 0.32, 0.3 ], data: [ LAYER.PAINT, spec.seed + 4, 0.7, damage ] } );

		}

		for ( let k = 0, n = Math.floor( fr( 0, 3 ) ); k < n; k ++ ) {

			const tx = fr( 1, w - 1 ), tz = - fr( 1, d - 1 ), r = fr( 0.45, 0.62 ), hh = fr( 0.9, 1.4 );
			const stand = rand() < 0.55 ? 0.6 : 0;
			const sd = [ LAYER.RUST, spec.seed, 0.6, damage ], st = [ 0.38, 0.36, 0.34 ];
			if ( stand ) for ( const [ dx, dz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) B.box( 'city', tx + dx * r * 0.7, H + stand / 2, tz + dz * r * 0.7, 0.06, stand, 0.06, { tint: st, data: sd } );
			this.roofObs( B, tx, H, tz, r + 0.45 );
			B.cyl( 'city', tx, H + stand, tz, r, r, hh, { segs: 12, tint: rand() < 0.5 ? [ 0.86, 0.86, 0.83 ] : rand() < 0.5 ? [ 0.13, 0.13, 0.13 ] : [ 0.26, 0.4, 0.6 ], data: [ LAYER.PAINT, spec.seed + k, 0.6, damage ] } );

		}

		if ( rand() < 0.7 ) {

			const dx = fr( 0.8, w - 0.8 ), dz = - 0.6;
			this.roofObs( B, dx, H, dz, 0.7 );
			B.rod( 'city', [ dx, H, dz ], [ dx, H + 0.9, dz ], 0.025, 0.025, { segs: 5, tint: [ 0.5, 0.5, 0.5 ], data: [ LAYER.PAINT, spec.seed, 0.5, damage ] } );
			B.cyl( 'city', dx, H + 0.75, dz + 0.05, 0.42, 0.42, 0.03, { rx: 1.1, ry: fr( - 0.4, 0.4 ), segs: 14, tint: [ 0.82, 0.82, 0.8 ], data: [ LAYER.PAINT, spec.seed + 7, 0.6, damage ] } );

		}

	}

	// the plot's boundary wall: along the front (with a gate) and the sides up to `yard` deep (the whole
	// plot when yard = 0), and a paved yard floor
	compoundWall( l, yard, h, gate ) {

		const { rand } = this;
		const B = this.at( l.x, l.z );
		const ry = Math.atan2( - l.n.x, - l.n.z );
		const tint = [ 0.88, 0.85, 0.79 ], data = [ rand() < 0.5 ? LAYER.CAST : LAYER.STONE, l.x * 0.1 + 3, 0.8, 0.3 ];
		const depth = yard > 0 ? yard : l.d;
		B.pushAt( l.x, 0, l.z, ry );
		// plot-local: x along the front (u), z toward the street (front edge at +d / 2)
		const zf = l.d / 2 - 0.12;
		const g = gate ? 3.2 : 0, gx = ( rand() - 0.5 ) * Math.max( 0, l.w - g - 2 );
		if ( gate ) l.gate = { x: gx, width: g, height: h };
		const seg = ( x0, x1 ) => x1 - x0 > 0.2 && B.box( 'city', ( x0 + x1 ) / 2, h / 2, zf, x1 - x0, h, 0.24, { tint, data } );
		seg( - l.w / 2, gx - g / 2 );
		seg( gx + g / 2, l.w / 2 );
		if ( gate ) B.box( 'city', gx, h * 0.45, zf - 0.02, g - 0.1, h * 0.9, 0.06, { tint: pickGate( rand ), data: [ LAYER.PAINT, l.z * 0.1, 0.7, 0.3 ] } );
		for ( const s of [ - 1, 1 ] ) B.box( 'city', s * ( l.w / 2 - 0.12 ), h / 2, zf - depth / 2, 0.24, h, depth, { tint, data } );
		if ( yard > 0 ) B.box( 'city', 0, 0.03, zf - yard / 2, l.w - 0.4, 0.06, yard, { tint: [ 0.8, 0.78, 0.74 ], data: [ LAYER.PAVEMENT, l.x, 0.6, 0.2 ], skip: 8 } );
		B.pop();

	}

	// ---------------------------------------------------------------- ground

	buildGround() {

		const H = this.half + 200;
		for ( let x = - H; x < H; x += CHUNK ) for ( let z = - H; z < H; z += CHUNK ) {

			const p = [ x, - 0.01, z, x + CHUNK, - 0.01, z, x + CHUNK, - 0.01, z + CHUNK, x, - 0.01, z + CHUNK ];
			this.at( x + 1, z + 1 ).part( 'city', new Part( p, [ 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0 ], [ x, z, x + CHUNK, z, x + CHUNK, z + CHUNK, x, z + CHUNK ], [ 0, 2, 1, 0, 3, 2 ] ), 0, 0, 0, { tint: this.look ? this.look.ground : [ 0.56, 0.54, 0.5 ], data: [ LAYER.DIRT, 1.3, 0, 0.2 ] } );

		}

		const p = [ - 8000, - 0.05, - 8000, 8000, - 0.05, - 8000, 8000, - 0.05, 8000, - 8000, - 0.05, 8000 ];
		this.at( 0, 0 ).part( 'city', new Part( p, [ 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0 ], [ 0, 0, 1, 0, 1, 1, 0, 1 ], [ 0, 2, 1, 0, 3, 2 ] ), 0, 0, 0, { tint: this.look ? this.look.ground.map( ( c ) => c * 0.9 ) : [ 0.5, 0.48, 0.46 ], data: [ LAYER.DIRT, 2.1, 0, 0.1 ] } );

	}

	finish() {

		const { city, window: win } = this.materials;
		for ( const B of this.chunks.values() ) {

			for ( const [ key, material ] of [ [ 'city', city ], [ 'window', win ] ] ) {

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
		this.grid = null;
		useStaticVelocity( this.group );

	}

	// distance from a point to a footprint (oriented rectangle)
	static footDist( b, x, z ) {

		const dx = x - b.x, dz = z - b.z;
		const u = Math.abs( dx * b.f.x + dz * b.f.z ) - b.hu, v = Math.abs( dx * b.n.x + dz * b.n.z ) - b.hv;
		return Math.hypot( Math.max( u, 0 ), Math.max( v, 0 ) );

	}

}

function signedArea( P ) {

	let a = 0;
	for ( let i = 0, j = P.length - 1; i < P.length; j = i ++ ) a += ( P[ j ][ 0 ] - P[ i ][ 0 ] ) * ( P[ j ][ 1 ] + P[ i ][ 1 ] );
	return a / 2;

}

// orient each triangle to agree with its vertex normals
function windFix( part ) {

	const p = part.p, n = part.n, I = part.idx;
	for ( let k = 0; k < I.length; k += 3 ) {

		const a = I[ k ], b = I[ k + 1 ], c = I[ k + 2 ];
		const ux = p[ b * 3 ] - p[ a * 3 ], uy = p[ b * 3 + 1 ] - p[ a * 3 + 1 ], uz = p[ b * 3 + 2 ] - p[ a * 3 + 2 ];
		const vx = p[ c * 3 ] - p[ a * 3 ], vy = p[ c * 3 + 1 ] - p[ a * 3 + 1 ], vz = p[ c * 3 + 2 ] - p[ a * 3 + 2 ];
		const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
		if ( fx * n[ a * 3 ] + fy * n[ a * 3 + 1 ] + fz * n[ a * 3 + 2 ] < 0 ) {

			I[ k + 1 ] = c;
			I[ k + 2 ] = b;

		}

	}

	return part;

}

const TINTS = [ [ 0.95, 0.93, 0.88 ], [ 0.88, 0.85, 0.79 ], [ 1, 0.95, 0.85 ], [ 0.82, 0.8, 0.77 ], [ 0.93, 0.88, 0.8 ] ];
const GATES = [ [ 0.2, 0.3, 0.45 ], [ 0.25, 0.4, 0.3 ], [ 0.55, 0.55, 0.52 ], [ 0.45, 0.2, 0.15 ], [ 0.12, 0.12, 0.12 ] ];
const pickTint = ( rand ) => TINTS[ Math.floor( rand() * TINTS.length ) % TINTS.length ];
const pickGate = ( rand ) => GATES[ Math.floor( rand() * GATES.length ) % GATES.length ];
