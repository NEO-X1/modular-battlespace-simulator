import { Mesh } from '../engine/index.js';
import { mulberry32 } from '../util/Noise.js';
import { Builder, sagPoints } from './GeoBuilder.js';
import { LAYER } from './CityMaterial.js';
import { courtyard, streetLife } from './StreetLife.js';

// Temporary, visual-only geometry. Positions seed the detail independently of
// the city's random stream and of the order in which the camera visits tiles.
const SIDE = 80;
const randomAt = ( p ) => mulberry32( Math.imul( Math.round( p.x * 100 ), 73856093 ) ^ Math.imul( Math.round( p.z * 100 ), 19349663 ) );
const iron = [ 0.12, 0.125, 0.12 ], zinc = [ 0.44, 0.46, 0.45 ], cream = [ 0.82, 0.77, 0.65 ];
const canvas = [ [ 0.22, 0.32, 0.29 ], [ 0.38, 0.20, 0.12 ], [ 0.64, 0.50, 0.32 ], [ 0.13, 0.25, 0.33 ] ];

// Scale one cached part. The many unique dimensions of streamed plots must
// not accumulate in the permanent primitive cache.
function box( B, x, y, z, sx, sy, sz, tint, layer = LAYER.PAINT, rx = 0 ) {

	B.box( 'city', x, y, z, 1, 1, 1, { sx, sy, sz, rx, tint, data: [ layer, x + z * 3, 0.42, 0 ] } );

}

function solar( B, count ) {

	const w = count * 1.06;
	for ( const x of [ - w * 0.38, w * 0.38 ] ) {

		box( B, x, 0.45, - 0.69, 0.07, 0.9, 0.07, iron );
		box( B, x, 0.19, 0.69, 0.07, 0.38, 0.07, iron );

	}
	B.pushAt( 0, 0.66, 0, 0, 0.36 );
	box( B, 0, 0, 0, w, 0.08, 1.88, zinc );
	for ( let i = 0; i < count; i ++ ) {

		B.box( 'city', ( i + 0.5 ) * 1.06 - w / 2, 0.066, 0, 1, 0.05, 1.8, {
			grain: 0, tint: [ 0.029, 0.054, 0.088 ], data: [ LAYER.SOLAR, i, 0, 0 ], skip: 8,
		} );

	}
	B.pop();

}

function cooler( B ) {

	box( B, 0, 0.12, 0, 1.3, 0.24, 0.98, iron );
	box( B, 0, 0.61, 0, 1.22, 0.86, 0.92, cream );
	B.cyl( 'city', 0.12, 1.035, 0, 0.35, 0.35, 0.04, { segs: 12, tint: iron, data: [ LAYER.PAINT, 0, 0, 0 ] } );
	for ( let i = - 2; i <= 2; i ++ ) box( B, 0.12, 1.08, i * 0.11, 0.68 - i * i * 0.04, 0.025, 0.023, zinc );
	box( B, - 0.7, 0.32, 0, 0.24, 0.54, 0.16, zinc );
	box( B, - 0.7, 0.12, 0.64, 0.16, 0.15, 1.35, zinc );
	box( B, - 0.7, 0.055, 1.23, 0.35, 0.11, 0.35, iron );

}

function roofShade( B, tint, enclosed ) {

	if ( enclosed ) {

		box( B, 0, 1.09, 0, 3.6, 2.18, 2.38, cream, LAYER.CAST );
		box( B, - 0.84, 0.99, 1.21, 0.95, 1.98, 0.09, iron );
		box( B, 0.69, 1.37, 1.21, 1.15, 0.75, 0.08, zinc );
		box( B, 0.69, 1.37, 1.26, 1, 0.63, 0.055, iron );

	} else {

		for ( const x of [ - 1.75, 1.75 ] ) for ( const z of [ - 1.12, 1.12 ] ) {

			const h = 2.27 - z * 0.08;
			box( B, x, h / 2, z, 0.085, h, 0.085, iron );

		}

	}
	box( B, 0, 2.29, 0, 4, 0.1, 2.8, tint, LAYER.PAINT, 0.08 );
	for ( let i = - 4; i <= 4; i ++ ) box( B, i * 0.44, 2.36, 0, 0.045, 0.065, 2.8, zinc, LAYER.PAINT, 0.08 );

}

function laundry( B, rand ) {

	for ( const s of [ - 1, 1 ] ) box( B, s * 1.85, 0.92, 0, 0.05, 1.84, 0.05, zinc );
	box( B, 0, 1.76, 0, 3.7, 0.025, 0.025, iron );
	for ( let j = 0; j < 5; j ++ ) {

		const x = ( j - 2 ) * 0.69, h = 0.48 + rand() * 0.69;
		const tint = rand() < 0.5 ? cream : canvas[ Math.floor( rand() * canvas.length ) ];
		const angle = 0.18 + rand() * 0.24;
		for ( const side of [ - 1, 1 ] ) {

			const length = side < 0 ? h : h * 0.65;
			box( B, x, 1.76 - Math.cos( angle ) * length / 2, side * Math.sin( angle ) * length / 2,
				0.57, length, 0.036, tint, LAYER.FABRIC, - side * angle );

		}

	}

}

function sideWindows( B, b, rand ) {

	const bays = Math.min( 3, Math.floor( b.hv / 1.95 ) );
	for ( const s of [ - 1, 1 ] ) {

		if ( rand() < 0.37 ) continue;
		const x = s * b.hu;
		for ( let i = 0; i < bays; i ++ ) {

			const z = ( ( i + 0.5 ) / bays - 0.5 ) * b.hv * 1.6;
			for ( let f = 1; f < b.lot.floors; f ++ ) {

				const y = 1.63 - f * 3.25;
				box( B, x, y, z, 0.09, 1.46, 1.29, cream, LAYER.CAST );
				box( B, x + s * 0.056, y, z, 0.03, 1.29, 1.13, iron, LAYER.GLASS );
				box( B, x + s * 0.08, y, z, 0.04, 1.33, 0.054, zinc );
				box( B, x + s * 0.08, y - 0.74, z, 0.29, 0.09, 1.5, cream, LAYER.CAST );
				if ( rand() < 0.26 ) {

					box( B, x + s * 0.16, y - 1.13, z, 0.32, 0.52, 0.86, cream );
					box( B, x + s * 0.33, y - 1.13, z + 0.1, 0.035, 0.39, 0.5, iron );

				}

			}

		}

	}

}

function building( B, b, city ) {

	const rand = randomAt( b ), look = city.look;
	const tint = canvas[ Math.floor( rand() * canvas.length ) ];
	const occupied = [ ...( b.roofObs || [] ) ];
	if ( b.roofProps ) occupied.push( b.roofProps );
	B.pushAt( b.x, b.h, b.z, Math.atan2( - b.n.x, - b.n.z ) );
	// Bounding circles clear the access tower, tanks and other roof furniture.
	// Mapped buildings may have concave outlines or a missing corner.
	const place = ( w, d, draw ) => {

		const hu = b.hu - w / 2 - 0.46, hv = b.hv - d / 2 - 0.46;
		const r = Math.hypot( w, d ) / 2;
		if ( hu < 0 || hv < 0 ) return;
		for ( let i = 0; i < 9; i ++ ) {

			const x = ( rand() * 2 - 1 ) * hu, z = ( rand() * 2 - 1 ) * hv;
			const p = B.toWorld( x, 0, z );
			if ( occupied.some( q => Math.hypot( p.x - q.x, p.z - q.z ) < q.r + r ) ) continue;
			if ( b.outline && ( ! city.inside( b.outline, p.x, p.z ) || city.nearPoly( b.outline, p.x, p.z, r + 0.3 ) ) ) continue;
			occupied.push( { x: p.x, z: p.z, r } );
			B.pushAt( x, 0, z );
			draw();
			B.pop();
			break;

		}

	};

	if ( rand() < ( look?.roofShade ?? 0.27 ) ) place( 4, 2.8, () => roofShade( B, tint, rand() < 0.38 ) );
	if ( rand() < ( look?.solar ?? 0.3 ) ) {

		const count = 2 + Math.floor( rand() * 3 );
		place( 1.06 * count, 1.9, () => solar( B, count ) );

	}
	if ( rand() < 0.58 ) place( 2, 2.7, () => cooler( B ) );
	if ( rand() < 0.41 ) place( 0.6, 0.6, () => {

		box( B, 0, 0.51, 0, 0.36, 1.02, 0.36, cream, LAYER.CAST );
		box( B, 0, 1.09, 0, 0.23, 0.16, 0.23, iron );
		box( B, 0, 1.2, 0, 0.51, 0.08, 0.51, zinc );

	} );
	if ( b.osm && rand() < 0.72 ) place( 1.9, 1.6, () => {

		const shell = { segs: 14, tint: rand() < 0.68 ? cream : [ 0.16, 0.24, 0.29 ], data: [ LAYER.PAINT, 0, 0, 0 ] };
		box( B, 0, 0.11, 0, 1.52, 0.22, 1.48, zinc, LAYER.CAST );
		B.cyl( 'city', 0, 0.22, 0, 0.61, 0.61, 1.42, shell );
		for ( const y of [ 0.43, 1.37 ] ) B.cyl( 'city', 0, y, 0, 0.64, 0.64, 0.075, shell );
		B.cyl( 'city', 0, 1.64, 0, 0.45, 0.61, 0.13, shell );
		B.cyl( 'city', 0, 1.77, 0, 0.28, 0.28, 0.07, { ...shell, tint: iron } );
		box( B, 0.73, 0.85, 0, 0.07, 1.7, 0.07, zinc );
		box( B, 0.61, 1.68, 0, 0.31, 0.07, 0.07, zinc );

	} );
	if ( b.lot ) {

		const shop = b.lot.kind === 'shop';
		if ( ! shop && rand() < 0.34 ) place( 3.8, 1, () => laundry( B, rand ) );
		// Distant blocks already have procedural windows on every face.
		if ( Math.hypot( b.lot.x, b.lot.z ) < city.mediumRadius ) sideWindows( B, b, rand );
		if ( rand() < ( shop ? 0.82 : 0.38 ) ) {

			const w = shop ? b.hu * 1.68 : Math.min( 3.6, b.hu );
			const x = shop ? 0 : ( rand() - 0.5 ) * b.hu;
			const h = ( shop ? 3.34 : 2.79 ) - b.h;
			box( B, x, h, b.hv + 0.79, w, 0.09, 1.72, tint, LAYER.FABRIC, 0.24 );
			box( B, x, h - 0.31, b.hv + 1.6, w, 0.26, 0.06, tint, LAYER.FABRIC );
			for ( const s of [ - 1, 1 ] ) box( B, x + s * ( w / 2 - 0.13 ), h - 0.28, b.hv + 0.74, 0.055, 0.055, 1.5, iron, LAYER.PAINT, - 0.12 );

		}
		if ( rand() < 0.7 ) {

			const x = ( b.hu - 0.27 ) * ( rand() < 0.5 ? 1 : - 1 );
			box( B, x, 0.23 - b.h / 2, b.hv + 0.11, 0.13, b.h - 0.04, 0.13, zinc );
			box( B, x, 0.26, b.hv + 0.06, 0.22, 0.22, 0.31, iron );

		}

	}
	B.pop();

}

function frontage( B, lot, city ) {

	const rand = randomAt( lot );
	const gate = lot.gate, edge = lot.w / 2;
	const width = lot.major ? 2.96 : 1.16;
	B.pushAt( lot.x, 0, lot.z, Math.atan2( - lot.n.x, - lot.n.z ) );
	B.pushAt( 0, 0, lot.d / 2 );
	courtyard( B, lot, rand, city.look );
	const sidewalk = ( a, b ) => {

		const len = b - a;
		if ( len < 0.18 ) return;
		const count = Math.ceil( len / 2.3 ), step = len / count;
		for ( let j = 0; j < count; j ++ ) {

			const x = a + step * ( j + 0.5 );
			const tone = 0.59 + rand() * 0.27;
			box( B, x, 0.068, ( width - 0.18 ) / 2, step - 0.025, 0.156, width - 0.18,
				[ tone, tone * 0.94, tone * 0.84 ], lot.major ? LAYER.PAVEMENT : LAYER.CONCRETE );
			if ( rand() > 0.055 ) box( B, x, 0.08, width - 0.09, step - 0.04, 0.185, 0.18, cream, LAYER.CAST );

		}
		if ( len > 3 && rand() < 0.18 ) {

			const x = ( a + b ) / 2;
			box( B, x, 0.157, width - 0.37, 0.77, 0.02, 0.35, iron );
			for ( let i = - 3; i <= 3; i ++ ) box( B, x + i * 0.1, 0.174, width - 0.37, 0.035, 0.016, 0.35, zinc );

		}

	};

	if ( gate ) {

		const { x, width: w, height: h } = gate;
		for ( const s of [ - 1, 1 ] ) {

			const u = x + s * ( w / 2 + 0.12 );
			box( B, u, h / 2, - 0.12, 0.31, h + 0.22, 0.37, cream, LAYER.CAST );
			box( B, u, h + 0.17, - 0.12, 0.39, 0.13, 0.44, cream, LAYER.CONCRETE );

		}
		sidewalk( - edge, x - w / 2 );
		sidewalk( x + w / 2, edge );
		box( B, x, 0.024, width / 2, w, 0.071, width, [ 0.48, 0.45, 0.4 ], LAYER.CONCRETE, 0.03 );

	} else sidewalk( - edge, edge );
	B.pop();
	B.pop();

}

// Only span a pair of poles along a single straight mapped segment. Use the
// outer end of a lot, clear of its driveway, on one side of the road.
function line( B, pole ) {

	const { x, z, angle, span } = pole;
	B.pushAt( x, 0, z, angle );
	box( B, 0, 3.67, 0, 0.19, 7.34, 0.19, [ 0.45, 0.41, 0.35 ], LAYER.CAST );
	box( B, 0, 6.97, 0, 0.115, 0.14, 1.13, iron );
	if ( pole.lamp ) {

		box( B, 0, 5.93, pole.street * 0.76, 0.08, 0.09, 1.6, zinc );
		box( B, 0, 5.91, pole.street * 1.57, 0.39, 0.17, 0.77, iron );
		box( B, 0, 5.8, pole.street * 1.57, 0.36, 0.08, 0.68, [ 1, 0.68, 0.35 ], LAYER.LAMP );

	}
	for ( const s of [ - 1, 1 ] ) {

		const d = s * 0.46;
		box( B, 0, 7.1, d, 0.09, 0.17, 0.09, zinc );
		if ( span ) {

			const points = sagPoints( [ 0, 7.18, d ], [ span, 7.18, d ], span * ( 0.025 + s * 0.003 ), 7 );
			B.tube( 'wire', points, 0.018, { radial: 4, tint: [ 0.045, 0.044, 0.042 ], data: [ LAYER.PAINT, 1, 0.018, 0 ] } );

		}

	}
	B.pop();

}

export class CityDetails {

	constructor( city ) {

		this.city = city;
		this.cells = new Map();
		this.active = new Set();
		const add = ( item, draw ) => {

			const i = Math.floor( item.x / SIDE ), j = Math.floor( item.z / SIDE );
			const key = i + ',' + j;
			if ( ! this.cells.has( key ) ) this.cells.set( key, { x: ( i + 0.5 ) * SIDE, z: ( j + 0.5 ) * SIDE, items: [], meshes: [] } );
			this.cells.get( key ).items.push( { item, draw } );

		};
		for ( const b of city.structures ) if ( ! b.ruin ) add( b, building );
		streetLife( city, add );
		const last = new Map();
		for ( const l of city.lots ) {

			if ( ! l.street || l.street === 'track' || l.street === 'pedestrian' ) continue;
			add( l, frontage );
			if ( l.n.x * l.segment.n.x + l.n.z * l.segment.n.z < 0 ) continue;
			const d = l.d / 2 + ( l.major ? 2.44 : 0.68 );
			const x = l.x - l.n.x * d - l.f.x * ( l.w / 2 - 0.48 );
			const z = l.z - l.n.z * d - l.f.z * ( l.w / 2 - 0.48 );
			const prev = last.get( l.segment );
			const span = prev && Math.hypot( x - prev.x, z - prev.z );
			if ( span < 17 ) continue;
			const pole = { x, z, angle: Math.atan2( - l.f.z, l.f.x ) };
			pole.lamp = l.major || randomAt( pole )() < 0.45;
			pole.street = Math.sign( l.n.x * l.f.z - l.n.z * l.f.x );
			if ( prev && span < 35 ) prev.span = span;
			last.set( l.segment, pole );
			add( pole, line );

		}

	}

	update( x, z, width ) {

		// Keep an extra ring resident to avoid rebuilding on small pans.
		const radius = width > ( this.active.size ? 690 : 620 ) ? 0 : Math.min( 285, 0.66 * width + 100 );
		if ( this.settled && Math.abs( x - this.settled.x ) < 3 && Math.abs( z - this.settled.z ) < 3 && Math.abs( radius - this.settled.radius ) < 3 ) return;
		this.settled = null;
		for ( const c of this.active ) {

			if ( radius && Math.hypot( c.x - x, c.z - z ) < radius + SIDE ) continue;
			for ( const mesh of c.meshes ) {

				this.city.group.remove( mesh );
				mesh.geometry.dispose();

			}
			c.meshes.length = 0;
			this.active.delete( c );

		}
		if ( ! radius ) return;
		const pending = [];
		for ( let i = Math.floor( ( x - radius ) / SIDE ); i <= Math.floor( ( x + radius ) / SIDE ); i ++ ) {

			for ( let j = Math.floor( ( z - radius ) / SIDE ); j <= Math.floor( ( z + radius ) / SIDE ); j ++ ) {

				const c = this.cells.get( i + ',' + j );
				if ( ! c || this.active.has( c ) ) continue;
				const distance = Math.hypot( c.x - x, c.z - z );
				if ( distance <= radius ) pending.push( { c, distance } );

			}

		}
		pending.sort( ( a, b ) => a.distance - b.distance );
		const start = performance.now();
		for ( const { c } of pending ) {

			this.build( c );
			if ( performance.now() - start > 3 ) return;

		}
		this.settled = { x, z, radius };

	}

	build( cell ) {

		const B = new Builder();
		for ( const { item, draw } of cell.items ) draw( B, item, this.city );
		for ( const [ key, batch ] of Object.entries( B.batches ) ) {

			const mesh = new Mesh( batch.build(), this.city.materials[ key ] );
			mesh.name = 'city-detail-' + key;
			mesh.castShadow = key === 'city';
			mesh.receiveShadow = mesh.staticVelocity = true;
			this.city.group.add( mesh );
			cell.meshes.push( mesh );

		}
		this.active.add( cell );

	}

}
