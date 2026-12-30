import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEATRES } from '../src/data/Theatres.js';
import { Group } from '../src/engine/index.js';
import { OsmCity } from '../src/city/OsmCity.js';
import { LAYER } from '../src/city/CityMaterial.js';
import { mulberry32 } from '../src/util/Noise.js';

for ( const [ id, theatre ] of Object.entries( THEATRES ) ) {

	test( `${ id } has matching city data and a navigable street network`, () => {

		const url = new URL( `../public/maps/${ theatre.map }.json`, import.meta.url );
		const map = JSON.parse( readFileSync( url, 'utf8' ) );
		assert.deepEqual( map.centre, { lat: theatre.lat, lon: theatre.lon } );
		assert.ok( map.buildings.length > 0 );
		assert.ok( map.roads.every( r => r.nodes.length === r.pts.length && r.pts.length >= 2 && r.width > 0 ) );
		const city = { map };
		OsmCity.prototype.buildGraph.call( city );
		const nodes = [ ...city.graph.nodes.values() ];
		const junction = nodes.find( n => Math.hypot( n.x, n.z ) < 500 && n.out.length > 2 );
		assert.ok( junction );
		const visited = new Set( [ junction ] );
		for ( const node of visited ) for ( const next of node.out ) visited.add( next );
		assert.ok( [ ...visited ].some( n => Math.hypot( n.x, n.z ) > 1000 ) );

	} );

}

function district( buildings = [] ) {

	return new OsmCity( {
		scene: new Group(), materials: { city: {}, window: {}, wire: {} },
		rand: mulberry32( 42 ), map: {
			half: 110, buildings,
			roads: [ { cls: 'residential', width: 7, nodes: [ 1, 2 ], pts: [ [ - 90, 0 ], [ 90, 0 ] ] } ],
		},
	} );

}

test( 'mapped facades face the street regardless of footprint winding', () => {

	const pts = [ [ - 6, 43 ], [ 6, 43 ], [ 6, 57 ], [ - 6, 57 ] ];
	for ( const outline of [ pts, pts.slice().reverse() ] ) {

		const city = district( [ { pts: outline, levels: 2 } ] );
		let faces = 0;
		for ( const mesh of city.group.children ) {

			if ( mesh.name !== 'city-city' ) continue;
			const { position, normal, vdata } = mesh.geometry.attributes;
			for ( let i = 0; i < position.count; i ++ ) {

				if ( vdata.getX( i ) !== LAYER.FACADE || position.getY( i ) > 0.01 ) continue;
				const dot = position.getX( i ) * normal.getX( i ) + ( position.getZ( i ) - 50 ) * normal.getZ( i );
				assert.ok( dot > 0 );
				faces ++;

			}

		}
		assert.equal( faces, 8 );

	}

} );

test( 'unmarked ribbons carry width, roof measurements stay on the upward faces', () => {

	const city = district();
	let foundRoad = false, foundRoof = false;
	for ( const mesh of city.group.children ) {

		if ( mesh.name !== 'city-city' ) continue;
		const { normal, vdata, uv } = mesh.geometry.attributes;
		for ( let i = 0; i < vdata.count; i ++ ) {

			if ( vdata.getX( i ) === LAYER.ASPHALT ) {

				foundRoad = true;
				assert.equal( vdata.getZ( i ), 0 );
				assert.equal( - vdata.getW( i ), 3.5 );
				assert.equal( Math.abs( uv.getX( i ) ), 3.5 );

			}
			if ( vdata.getX( i ) === LAYER.ROOF ) {

				foundRoof = true;
				assert.ok( normal.getY( i ) > 0.99 );
				assert.ok( uv.getX( i ) <= vdata.getZ( i ) + 0.001 );
				assert.ok( uv.getY( i ) <= vdata.getW( i ) + 0.001 );

			}

		}

	}
	assert.ok( foundRoad && foundRoof );

} );

test( 'detail meshes leave the street clear, release geometry, and rebuild deterministically', () => {

	const city = district();
	const base = city.group.children.length;
	const visit = () => {

		for ( let i = 0; i < 20; i ++ ) city.details.update( 0, 0, 130 );
		return city.group.children.slice( base );

	};
	const meshes = visit();
	assert.ok( meshes.some( m => m.geometry.attributes.vdata?.array.some( ( a, i ) => i % 4 === 0 && a === LAYER.LEAVES ) ) );
	assert.ok( meshes.some( mesh => mesh.name === 'city-detail-wire' ) );
	let released = 0;
	for ( const m of meshes ) {

		m.geometry.addEventListener( 'dispose', () => released ++ );
		const { position } = m.geometry.attributes;
		assert.ok( position.array.every( Number.isFinite ) );
		for ( let i = 0; i < position.count; i ++ ) {

			if ( position.getY( i ) < 4 ) assert.ok( Math.abs( position.getZ( i ) ) >= 3.5 );

		}

	}
	city.details.update( 1200, 1200, 130 );
	assert.equal( released, meshes.length );
	assert.equal( city.group.children.length, base );
	const rebuilt = visit();
	assert.equal( rebuilt.length, meshes.length );
	rebuilt.forEach( ( m, i ) => assert.deepEqual( m.geometry.attributes.position.array, meshes[ i ].geometry.attributes.position.array ) );
	city.details.update( 0, 0, 1000 );
	assert.equal( city.group.children.length, base );

} );
