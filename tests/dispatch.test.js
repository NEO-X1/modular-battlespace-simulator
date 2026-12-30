import test from 'node:test';
import assert from 'node:assert/strict';
import { Assignment, LostSignal, assignments } from '../src/sim/Dispatch.js';
import { Strike } from '../src/sim/Strike.js';
import { SCENARIOS, readMission } from '../src/data/Scenarios.js';
import { mulberry32 } from '../src/util/Noise.js';

const vehicle = x => ( { alive: true, position: { x, z: 0 }, speed: 6 } );
function fixture( scenario, seed = 7 ) {

	const k = {
		scenario, rand: mulberry32( seed ), spots: [], app: { mode: 'IR' }, mode: 'play', time: 0,
		traffic: { edgeLen: () => 80 }, t() { return this.time; },
		pickEdge: () => [ {}, {} ], parkOn() { return vehicle( this.spots.length * 200 ); },
		departAll( [ v ] ) { this.departed = v; }, say() {},
		sensor: { spi: { x: 0, z: 0 }, cueTo( get, v ) { this.spi = get(); this.track = v; }, breakTrack() { this.track = null; } },
	};
	if ( scenario === 'rescue' ) k.rescue = new LostSignal( k );
	return k;

}

test( 'rescue offers three distinct signals, randomizes the clinic and never fires', () => {

	const seen = new Set();
	for ( let i = 1; i <= 25; i ++ ) {

		const k = fixture( 'rescue', i ), r = k.rescue;
		seen.add( r.team.id );
		assert.equal( new Set( r.channels.map( c => c.code ) ).size, 3 );
		assert.equal( Strike.prototype.cleared.call( k ), false );
		r.cue( k, false );
		assert.equal( Strike.prototype.tryFire.call( k ), 'idle' );
		assert.equal( r.phase, 'search' );
		while ( r.current !== r.team ) r.cue( k );
		r.update( k, 4 );
		Strike.prototype.tryFire.call( k );
		assert.equal( k.departed, r.team.van );
		r.update( k, 10 );
		assert.equal( r.phase, 'switch' );
		assert.equal( k.sensor.track, null );
		r.update( k, 10 );
		assert.equal( r.contact, 8 );
		k.app.mode = 'EO';
		k.sensor.spi = { x: -200, z: 0 };
		r.update( k, 3 );
		assert.equal( r.contact, 8 );
		r.cue( k );
		r.update( k, 8 );
		assert.ok( r.success && k.endAt > 0 && r.debrief().score > 2500 );

	}
	assert.equal( seen.size, 3 );

} );

test( 'wrong beacon costs eight seconds and timeout locks the final result', () => {

	const k = fixture( 'rescue' ), r = k.rescue;
	while ( r.current === r.team ) r.cue( k );
	r.cue( k, false );
	r.update( k, 4 );
	r.send( k );
	assert.equal( r.remaining, 93 );
	assert.equal( r.errors, 1 );
	r.update( k, 94 );
	assert.equal( r.success, false );
	assert.equal( r.debrief().score, 0 );
	r.send( k );
	assert.equal( k.departed, undefined );

} );

test( 'the menu and mission links agree on six playable scenarios', () => {

	assert.deepEqual( Object.keys( SCENARIOS ), [ 'convoy', 'tic', 'scoot', 'missile', 'vbied', 'overwatch' ] );
	for ( const scenario of Object.keys( SCENARIOS ) ) {

		assert.equal( readMission( new URLSearchParams( { scenario } ) ).scenario, scenario );
		assert.equal( typeof Strike.prototype[ 'build_' + scenario ], 'function' );

	}

} );

test( 'retired missions in links and saves fall back to Convoy without changing aircraft', () => {

	const original = Object.getOwnPropertyDescriptor( globalThis, 'localStorage' );
	try {

		for ( const scenario of [ 'hvt', 'meet', 'rescue', 'unknown' ] ) {

			const saved = { scenario, aircraft: 'ah64', theatre: 'kandahar' };
			Object.defineProperty( globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify( saved ) } } );
			assert.deepEqual( readMission( new URLSearchParams() ), { ...saved, scenario: 'convoy' } );
			assert.equal( readMission( new URLSearchParams( { scenario } ) ).scenario, 'convoy' );
			assert.equal( readMission( new URLSearchParams( 'scenario=missile' ) ).scenario, 'missile' );

		}

	} finally {

		if ( original ) Object.defineProperty( globalThis, 'localStorage', original );
		else delete globalThis.localStorage;

	}

} );

test( 'retired city links and saves keep the aircraft and scenario on the replacement map', () => {

	const original = Object.getOwnPropertyDescriptor( globalThis, 'localStorage' );
	const saved = { theatre: 'east-mosul', aircraft: 'ah64', scenario: 'overwatch' };
	try {

		Object.defineProperty( globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify( saved ) } } );
		assert.deepEqual( readMission( new URLSearchParams() ), { ...saved, theatre: 'raqqa' } );
		saved.theatre = 'kandahar';
		assert.deepEqual( readMission( new URLSearchParams( 'theatre=east-mosul' ) ), { ...saved, theatre: 'raqqa' } );
		assert.deepEqual( readMission( new URLSearchParams() ), saved );
		assert.deepEqual( readMission( new URLSearchParams( 'theatre=tunis' ) ), { ...saved, theatre: 'sanaa' } );
		saved.theatre = 'tunis';
		assert.deepEqual( readMission( new URLSearchParams() ), { ...saved, theatre: 'sanaa' } );
		assert.deepEqual( readMission( new URLSearchParams( 'theatre=panama-city' ) ), { ...saved, theatre: 'panama-city' } );

	} finally {

		if ( original ) Object.defineProperty( globalThis, 'localStorage', original );
		else delete globalThis.localStorage;

	}

} );

test( 'every active combat sortie has an achievable optional assignment worth 500 points once', () => {

	for ( const id of Object.keys( SCENARIOS ) ) {

		assert.ok( assignments[ id ] );
		const k = fixture( id ), a = new Assignment( k );
		const cars = [ vehicle( 0 ), vehicle( 50 ), vehicle( 100 ) ];
		k.objs = cars.map( v => ( { refs: [ v ] } ) );
		k.convoyRun = { vs: cars };
		k.vDciv = cars[ 0 ];
		k.ff = { x: 0, z: 0, vehicles: cars.slice( 0, 2 ) };
		k.departure = 30;
		k.scoot = { v: cars[ 0 ], launched: true };
		for ( const v of cars ) {

			k.sensor.cueTo( () => v.position, v );
			a.update( k, 13 );
			k.app.mode = 'EO';
			a.update( k, 4 );

		}
		assert.equal( a.bonus, 500, id );
		assert.equal( a.progress, 1, id );

	}

} );

test( 'a lost feed resets the continuous challenge, and a missed window stays closed', () => {

	const k = fixture( 'hvt' ), a = new Assignment( k );
	k.hvt = { v: vehicle( 0 ) };
	k.sensor.track = k.hvt.v;
	a.update( k, 6 );
	assert.equal( a.progress, 0.5 );
	k.sensor.coasting = true;
	a.update( k, 0.1 );
	assert.equal( a.progress, 0 );
	const checkpoint = fixture( 'vbied' ), b = new Assignment( checkpoint );
	checkpoint.departure = checkpoint.time;
	b.update( checkpoint, 1 );
	assert.equal( b.state, 'closed' );
	assert.equal( b.bonus, 0 );

} );
