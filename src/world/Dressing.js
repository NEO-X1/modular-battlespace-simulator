// Dresses the city with the scanned props (ScanSet): rubbish and bins, tyre stacks, oil drums,
// cars under covers along the streets; plastic chairs, gas bottles and crates on the roofs; and the
// target sites (crates and ammunition boxes in the cache yard, drums and gas bottles in the depot,
// a generator and tyres in the courtyard).

export function dressCity( { set, city, traffic, strike, rand } ) {

	const fr = ( a, b ) => a + ( b - a ) * rand();
	const pick = ( a ) => a[ Math.floor( rand() * a.length ) % a.length ];
	const clear = ( x, z, r ) => traffic.vehicles.every( ( v ) => Math.hypot( v.position.x - x, v.position.z - z ) > r + v.len * 0.5 );

	// ---- groups
	const tyres = ( x, z, yaw ) => {

		const n = 1 + Math.floor( rand() * 5 );
		// lying flat (the scan stands upright: its 0.16 m width becomes the height)
		for ( let k = 0; k < n; k ++ ) set.place( 'old_tyre', x + fr( - 0.04, 0.04 ), 0.08 + k * 0.165, z + fr( - 0.04, 0.04 ), yaw, { tilt: Math.PI / 2 } );
		if ( rand() < 0.5 ) set.place( 'old_tyre', x + fr( 0.7, 1 ), 0, z + fr( - 0.3, 0.3 ), yaw + 1.2, { roll: fr( - 0.25, 0.25 ) } );

	};

	const drums = ( x, z, yaw ) => {

		const n = 2 + Math.floor( rand() * 4 );
		for ( let k = 0; k < n; k ++ ) {

			const a = yaw + k * 1.3, d = k ? fr( 0.6, 0.75 ) : 0;
			const px = x + Math.cos( a ) * d, pz = z + Math.sin( a ) * d;
			const name = rand() < 0.5 ? 'Barrel_01' : 'barrel_03';
			if ( rand() < 0.2 ) set.place( name, px, 0.29, pz, fr( 0, 6.3 ), { tilt: Math.PI / 2 } );
			else set.place( name, px, 0, pz, fr( 0, 6.3 ) );

		}

	};

	const rubbish = ( x, z, yaw ) => {

		if ( rand() < 0.35 ) set.place( 'metal_trash_can', x, 0, z, yaw );
		for ( let k = 0, n = 2 + Math.floor( rand() * 4 ); k < n; k ++ ) set.place( 'trashbag', x + fr( - 1.3, 1.3 ), 0, z + fr( - 0.9, 0.9 ), fr( 0, 6.3 ), { scale: fr( 0.85, 1.15 ) } );
		if ( rand() < 0.5 ) set.place( 'cardboard_box_01', x + fr( - 1.5, 1.5 ), 0, z + fr( - 1, 1 ), fr( 0, 6.3 ), { roll: rand() < 0.3 ? Math.PI / 2 : 0 } );

	};

	const crates = ( x, z, yaw, n ) => {

		for ( let k = 0; k < n; k ++ ) {

			const name = pick( [ 'old_military_crate', 'old_military_crate', 'wooden_crate_02', 'plastic_crate_01', 'cardboard_box_01' ] );
			const sz = set.size( name );
			const col = k % 3, layer = Math.floor( k / 3 );
			set.place( name, x + Math.cos( yaw ) * col * ( sz[ 0 ] + 0.1 ), layer * sz[ 1 ], z - Math.sin( yaw ) * col * ( sz[ 0 ] + 0.1 ), yaw + fr( - 0.05, 0.05 ) );

		}

	};

	// ---- the target sites
	const S = strike.sites;
	if ( S ) {

		// plot-local (u across, v deep, 0..1 inside a 1.5 m margin) -> [ x, z ]
		const inLot = ( l, u, v ) => {

			const uu = ( u - 0.5 ) * ( l.w - 3 ), vv = ( v - 0.5 ) * ( l.d - 3 );
			return [ l.x + l.f.x * uu + l.n.x * vv, l.z + l.f.z * uu + l.n.z * vv ];

		};
		// A: the courtyard: a generator by the wall, tyres, drums, chairs
		{

			const l = S.A;
			set.place( 'portable_generator', ...xz( inLot( l, 0.1, 0.15 ) ), 0.4 );
			tyres( ...inLot( l, 0.85, 0.15 ), 0 );
			drums( ...inLot( l, 0.12, 0.85 ), 0 );
			for ( let k = 0; k < 3; k ++ ) set.place( 'plastic_monobloc_chair_01', ...xz( inLot( l, 0.8 + k * 0.06, 0.82 ) ), fr( 0, 6.3 ) );

		}

		// C: the cache yard: stacks of ammunition and wooden crates, drums
		{

			const c = strike.cache.yard;
			crates( c.x - 2.5, c.z - 1.5, c.yaw, 6 );
			crates( c.x + 0.8, c.z + 1.2, c.yaw + Math.PI / 2, 5 );
			drums( c.x + 2.5, c.z - 2, 0 );

		}

		// D: the depot: drums, gas bottles, a generator, tyres
		{

			const l = S.D;
			drums( ...inLot( l, 0.15, 0.15 ), 0 );
			drums( ...inLot( l, 0.85, 0.85 ), 1 );
			for ( let k = 0; k < 6; k ++ ) set.place( 'small_lpg_tank', ...xz( inLot( l, 0.8 + ( k % 3 ) * 0.05, 0.12 + Math.floor( k / 3 ) * 0.05 ) ), fr( 0, 6.3 ) );
			set.place( 'portable_generator', ...xz( inLot( l, 0.15, 0.85 ) ), 1.2 );
			tyres( ...inLot( l, 0.5, 0.9 ), 0 );

		}

	}

	// ---- along the streets of the outskirts: every edge of the network, both verges
	const seen = new Set();
	for ( const a of traffic.nodes.values() ) for ( const b of a.out ) {

		const key = a.id < b.id ? a.id + '-' + b.id : b.id + '-' + a.id;
		if ( seen.has( key ) ) continue;
		seen.add( key );
		const L = Math.hypot( b.x - a.x, b.z - a.z );
		if ( L < 24 ) continue;
		const dx = ( b.x - a.x ) / L, dz = ( b.z - a.z ) / L;
		const yaw = Math.atan2( dx, dz ); // models are long along z: turned to lie along the street
		// on the verge between the asphalt and the plots
		const side0 = traffic.graph ? traffic.graph.width( a, b ) / 2 + 0.6 : 5.9;
		for ( const side of [ - 1, 1 ] ) {

			// sparse, and only where the sensor works (the far city is seen from kilometres away)
			if ( rand() > 0.16 ) continue;
			const s = fr( 6, L - 6 );
			const x = a.x + dx * s - dz * side0 * side, z = a.z + dz * s + dx * side0 * side;
			if ( Math.hypot( x, z ) > 760 || ! clear( x, z, 3 ) ) continue;
			const r = rand();
			if ( r < 0.32 ) rubbish( x, z, yaw );
			else if ( r < 0.5 ) tyres( x, z, fr( 0, 6.3 ) );
			else if ( r < 0.66 ) drums( x, z, fr( 0, 6.3 ) );
			else if ( r < 0.86 ) set.place( 'covered_car', x - dz * side * 0.3, 0, z + dx * side * 0.3, yaw + ( rand() < 0.5 ? 0 : Math.PI ) + fr( - 0.06, 0.06 ) );
			else set.place( 'portable_generator', x, 0, z, fr( 0, 6.3 ) );

		}

	}

	// ---- roofs: chairs (people sit up there in the evening), gas bottles, crates
	for ( const b of city.structures ) {

		if ( b.ruin || ! b.h || b.h < 3 || rand() > 0.05 || Math.hypot( b.x, b.z ) > 800 ) continue;
		if ( b.hu < 2.5 || b.hv < 2.5 ) continue;
		// a point on the roof, inside the parapet
		const onRoof = () => {

			const u = ( rand() - 0.5 ) * ( b.hu * 2 - 2.4 ), v = ( rand() - 0.5 ) * ( b.hv * 2 - 2.4 );
			const x = b.x + b.f.x * u + b.n.x * v, z = b.z + b.f.z * u + b.n.z * v;
			b.roofProps = { x, z, r: 1.7 };
			return [ x, z ];

		};

		const r = rand();
		if ( r < 0.45 ) {

			const [ cx, cz ] = onRoof();
			for ( let k = 0, n = 2 + Math.floor( rand() * 3 ); k < n; k ++ ) set.place( 'plastic_monobloc_chair_01', cx + fr( - 1.2, 1.2 ), b.h, cz + fr( - 1.2, 1.2 ), fr( 0, 6.3 ) );

		} else if ( r < 0.8 ) {

			const [ cx, cz ] = onRoof();
			for ( let k = 0, n = 1 + Math.floor( rand() * 3 ); k < n; k ++ ) set.place( rand() < 0.5 ? 'propane_tank' : 'small_lpg_tank', cx + k * 0.5, b.h, cz + fr( - 0.1, 0.1 ), fr( 0, 6.3 ) );

		} else {

			const [ cx, cz ] = onRoof();
			set.place( 'plastic_crate_01', cx, b.h, cz, fr( 0, 6.3 ) );

		}

	}


}

// [ x, z ] -> x, y = 0, z
const xz = ( p ) => [ p[ 0 ], 0, p[ 1 ] ];
