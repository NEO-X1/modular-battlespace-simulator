// What stands where: the roof height over the city on a 1 m grid (0.25 m steps, 0 = open ground), from the
// buildings' footprints (OsmCity structures: centre x, z, half extents hu along f and hv along n, height h) and the
// sortie's target buildings. The effects use it: smoke and fragments stop at walls instead of passing through,
// debris comes to rest on roofs, the smoke columns ride up over roofs (`smooth`: a coarser grid, widened and
// blurred, for the GPU).
//
//   const hf = HeightField.fromCity( city, extra )   extra: [ { fp: { x, z, hu, hv, f, n }, height } ]
//   hf.at( x, z ) -> metres          hf.set( fp, h ) (a building collapsed: its footprint to h)
//   hf.smooth -> { data: Float32Array, n, cell, x0, z0, version }

const STEP = 0.25;

export class HeightField {

	constructor( half, cell = 1 ) {

		this.cell = cell;
		this.x0 = - half;
		this.z0 = - half;
		this.n = Math.ceil( half * 2 / cell );
		this.h = new Uint8Array( this.n * this.n );
		this.smooth = { data: null, n: 0, cell: 4, x0: - half, z0: - half, version: 0 };

	}

	static fromCity( city, extra = [] ) {

		const hf = new HeightField( city.half || 1300 );
		for ( const s of city.structures ) if ( ! s.ruin ) hf.stamp( s, s.h );
		for ( const b of extra ) if ( b.fp ) hf.stamp( b.fp, b.height );
		hf.buildSmooth();
		return hf;

	}

	at( x, z ) {

		const i = Math.floor( ( x - this.x0 ) / this.cell ), j = Math.floor( ( z - this.z0 ) / this.cell );
		if ( i < 0 || j < 0 || i >= this.n || j >= this.n ) return 0;
		return this.h[ j * this.n + i ] * STEP;

	}

	// the oriented footprint's cells raised to h (overwrite: set them to h, a collapse)
	stamp( s, h, overwrite = false ) {

		const v = Math.min( 255, Math.max( 0, Math.round( h / STEP ) ) );
		const r = Math.hypot( s.hu, s.hv ), c = this.cell, n = this.n;
		const i0 = Math.max( 0, Math.floor( ( s.x - r - this.x0 ) / c ) ), i1 = Math.min( n - 1, Math.floor( ( s.x + r - this.x0 ) / c ) );
		const j0 = Math.max( 0, Math.floor( ( s.z - r - this.z0 ) / c ) ), j1 = Math.min( n - 1, Math.floor( ( s.z + r - this.z0 ) / c ) );
		for ( let j = j0; j <= j1; j ++ ) {

			const dz = this.z0 + ( j + 0.5 ) * c - s.z;
			for ( let i = i0; i <= i1; i ++ ) {

				const dx = this.x0 + ( i + 0.5 ) * c - s.x;
				if ( Math.abs( dx * s.f.x + dz * s.f.z ) > s.hu || Math.abs( dx * s.n.x + dz * s.n.z ) > s.hv ) continue;
				const k = j * n + i;
				this.h[ k ] = overwrite ? v : Math.max( this.h[ k ], v );

			}

		}

	}

	set( s, h ) {

		this.stamp( s, h, true );
		this.buildSmooth();

	}

	// 4 m cells: the highest roof in each, widened by a cell and blurred (smoke rises before it reaches a wall)
	buildSmooth() {

		const S = this.smooth, k = Math.round( S.cell / this.cell ), m = Math.ceil( this.n / k ), n = this.n;
		const mx = new Float32Array( m * m );
		for ( let J = 0; J < m; J ++ ) for ( let I = 0; I < m; I ++ ) {

			let best = 0;
			for ( let j = J * k; j < Math.min( n, J * k + k ); j ++ ) for ( let i = I * k; i < Math.min( n, I * k + k ); i ++ ) {

				const v = this.h[ j * n + i ];
				if ( v > best ) best = v;

			}

			mx[ J * m + I ] = best * STEP;

		}

		const dil = new Float32Array( m * m ), out = new Float32Array( m * m );
		const pass = ( src, dst, op ) => {

			for ( let J = 0; J < m; J ++ ) for ( let I = 0; I < m; I ++ ) {

				let acc = op === 'max' ? 0 : 0, w = 0;
				for ( let dj = - 1; dj <= 1; dj ++ ) for ( let di = - 1; di <= 1; di ++ ) {

					const a = I + di, b = J + dj;
					if ( a < 0 || b < 0 || a >= m || b >= m ) continue;
					const v = src[ b * m + a ];
					if ( op === 'max' ) acc = Math.max( acc, v );
					else {

						acc += v;
						w ++;

					}

				}

				dst[ J * m + I ] = op === 'max' ? acc : acc / w;

			}

		};

		pass( mx, dil, 'max' );
		pass( dil, out, 'blur' );
		S.data = out;
		S.n = m;
		S.version ++;

	}

}
