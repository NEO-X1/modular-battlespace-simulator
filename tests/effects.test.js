import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from '../src/engine/index.js';
import { Blast, DEBRIS } from '../src/fx/Blast.js';
import { WEAPONS } from '../src/data/Weapons.js';
import { Strike } from '../src/sim/Strike.js';
import { drawSpot, gateVisible, trackGate } from '../src/ui/TrackGate.js';

const camera = new PerspectiveCamera( 30, 16 / 9, 0.1, 5000 );
camera.position.set( 0, 3, 100 );
camera.updateMatrixWorld();
const still = { x: 0, z: 0 };

test( 'missile platform is a single marked vehicle with one delayed flash and smooth recovery', () => {

	const strike = Object.create( Strike.prototype );
	const lot = { x: 300, z: 5, w: 16, d: 20, f: { x: 1, z: 0 }, n: { x: 0, z: 1 } };
	let visible = true, blasts = 0;
	const noop = () => {};
	Object.assign( strike, {
		city: { emptyLots: [ lot ] }, rand: () => 0, sensor: { t: 5 }, st: { hostile: 0 }, timers: [],
		traffic: {
			add: o => ( { ...o, position: new Vector3( o.x, 0, o.z ), alive: true } ),
			kill: v => { const alive = v.alive; v.alive = false; return alive; },
		},
		app: { hud: { proj: () => ( { on: visible } ) } }, platformFlashT: - Infinity,
		vehicleFire: noop, debrisField: noop, wreckSpray: noop, explode: () => blasts ++, fireball: noop, fx: { addFire: noop },
	} );
	strike.build_missile();
	assert.equal( strike.objs.length, 1 );
	const v = strike.objs[ 0 ].refs[ 0 ];
	assert.equal( v.kind, 'platform' );
	assert.equal( v.obj, strike.objs[ 0 ].id );
	strike.killVehicle( v, lot.x, lot.z );
	strike.killVehicle( v, lot.x, lot.z );
	assert.equal( strike.st.hostile, 1 );
	assert.equal( strike.timers.length, 1 );
	assert.equal( strike.platformFlash(), 0 );
	strike.sensor.t = strike.timers[ 0 ].t;
	strike.timers[ 0 ].fn();
	assert.equal( blasts, 1 );
	let prev = strike.platformFlash();
	assert.ok( prev > 0.9 && prev <= 1 );
	for ( let i = 0; i < 120; i ++ ) {

		strike.sensor.t += 1 / 60;
		const value = strike.platformFlash();
		assert.ok( value >= 0 && value <= prev );
		prev = value;

	}
	assert.equal( prev, 0 );
	visible = false;
	strike.platformBlast( lot.x, lot.z );
	assert.equal( blasts, 2 );
	assert.equal( strike.platformFlash(), 0 );

} );

test( 'IR spot blinks at 12 Hz and brackets blink at 6 Hz for three seconds after impact', () => {

	let lit = false;
	const c = { createRadialGradient: () => ( { addColorStop() {} } ), fillRect() { lit = true; } };
	const hud = { c, proj: () => ( { on: true, x: 5, y: 5 } ) };
	const st = { sensor: { spi: still, spiY: 0 }, lasing: true, mode: 'IR' };
	for ( const fps of [ 24, 30, 60, 120 ] ) {

		let flashes = 0;
		lit = false;
		for ( let i = 0; i < fps; i ++ ) {

			st.sensor.t = ( i + 0.5 ) / fps;
			const wasLit = lit;
			lit = false;
			drawSpot( hud, st );
			if ( lit && ! wasLit ) flashes ++;

		}
		assert.equal( flashes, 12 );

	}
	assert.equal( gateVisible( - 1 ), true );
	for ( let i = 0; i < 36; i ++ ) assert.equal( gateVisible( ( i + 0.5 ) / 12 ), i % 2 === 1 );
	assert.equal( gateVisible( 3 ), true );

} );

test( 'missile makes a brief, accelerated pass and impacts on the original frame', () => {

	const start = new Vector3( 0, 100, 0 );
	const w = {
		W: { style: 'missile' }, t: 0, tof: 1, start, ctrl: start.clone().multiplyScalar( 0.5 ),
		pos: start.clone(), prev: start.clone(), aim: new Vector3(), aimY: 0,
	};
	const streaks = [];
	let impacts = 0;
	const sim = { inflight: [ w ], blast: { streak: p => streaks.push( p.y ) }, impact: () => impacts ++ };
	for ( let i = 0; i < 63; i ++ ) Strike.prototype.updateWeapons.call( sim, 1 / 64 );
	assert.equal( streaks.length, 5 );
	assert.ok( streaks[ 4 ] - streaks[ 3 ] < - 3 );
	assert.equal( impacts, 0 );
	Strike.prototype.updateWeapons.call( sim, 1 / 64 );
	assert.equal( impacts, 1 );
	assert.equal( streaks.length, 5 );
	assert.equal( w.pos.y, 0 );

} );

function particles() {

	const blast = new Blast( { depthTexture: null } );
	// Inspect the packed instances without opening a WebGPU device.
	blast.buffer.write = data => assert.ok( data.every( Number.isFinite ) );
	return blast;

}

function cannonHit( mat ) {

	const b = particles();
	const sim = Object.assign( Object.create( Strike.prototype ), {
		blast: b, bldgs: [], traffic: { vehicles: mat === DEBRIS.METAL ? [ { alive: true, position: still } ] : [] },
		civStructures: () => mat === DEBRIS.CONCRETE ? [ { ...still, h: 6 } ] : [],
		footDist: () => 0, agcKick() {}, applyDamage() {},
	} );
	sim.impact( { W: WEAPONS.M230, type: 'M230', aim: still, pos: new Vector3(),
		prev: new Vector3( - 2, 1, 0 ), g: { last: false } } );
	return b;

}

test( 'cannon hits show sparks on metal, chipped roofs and more airborne dust at ground level', () => {

	const metal = cannonHit( DEBRIS.METAL ), roof = cannonHit( DEBRIS.CONCRETE ), road = cannonHit( DEBRIS.SOIL );
	const sparks = b => b.F.kind.subarray( 0, b.fn ).filter( k => k === 3 ).length;
	assert.ok( sparks( metal ) > sparks( roof ) && sparks( roof ) > sparks( road ) );
	assert.ok( road.pn > roof.pn && roof.pn > metal.pn );
	assert.equal( metal.rn, 0 );
	assert.equal( roof.R.y[ 0 ], 6 );
	assert.equal( road.R.y[ 0 ], 0 );
	for ( const [ b, material ] of [ [ metal, DEBRIS.METAL ], [ road, DEBRIS.SOIL ], [ roof, DEBRIS.CONCRETE ] ] ) {

		const chip = b.F.kind.subarray( 0, b.fn ).indexOf( 0 );
		assert.equal( b.F.mat[ chip ], material );
		assert.equal( b.P.type.subarray( 0, b.pn ).includes( 1 ), false );

	}

} );

test( 'a cannon flash gives way to windblown dust and cooling debris even on slow frames', () => {

	for ( const fps of [ 10, 60 ] ) {

		const b = cannonHit( DEBRIS.SOIL );
		const step = () => b.update( 1 / fps, { x: 3, z: 1 }, camera );
		step();
		assert.ok( b.P.type.subarray( 0, b.pn ).includes( 2 ) );
		const hot = b.data[ 4 ];
		for ( let i = 1; i < fps / 2; i ++ ) step();
		assert.ok( b.pn > 0 && b.P.type.subarray( 0, b.pn ).every( k => k === 0 ) );
		for ( let i = fps / 2; i < fps * 4; i ++ ) step();
		assert.ok( b.ca.subarray( 0, b.pn ).some( opacity => opacity > 0.08 ) );
		assert.equal( b.fn, 0 );
		for ( let i = fps * 4; i < fps * 9; i ++ ) step();
		assert.ok( b.ca.subarray( 0, b.pn ).some( opacity => opacity > 0.065 ) );
		for ( let i = fps * 9; i < fps * 16; i ++ ) step();
		assert.equal( b.pn + b.fn, 0 );
		assert.ok( b.rn > 1 && b.data[ 4 ] < hot );

	}

} );

test( 'a slow frame displays the peak before the dust starts', () => {

	const b = particles();
	b.spawn( 0, 2, 0, { type: 2, life: 0.085, a0: 1 } );
	b.spawn( 0, 2, 0, { type: 0, delay: 0.15, fin: 0.1 } );
	b.update( 0.1, still, camera );
	assert.equal( b.count, 1 );
	assert.equal( Math.floor( b.data[ 7 ] ), 2 );
	assert.ok( b.data[ 5 ] > 0.9 );
	b.update( 0.1, still, camera );
	assert.equal( b.count, 1 );
	assert.equal( Math.floor( b.data[ 7 ] ), 0 );
	assert.ok( Math.abs( b.data[ 5 ] - 0.4 ) < 1e-5 );

} );

test( 'delayed dust travels consistently across frame rates', () => {

	for ( const fps of [ 10, 24, 30, 60, 120 ] ) {

		const b = particles();
		b.spawn( 0, 1, 0, { delay: 0.025, vx: 70, drag: 7, wf: 0 } );
		for ( let i = 0; i < fps / 2; i ++ ) b.update( 1 / fps, still, camera );
		assert.ok( Math.abs( b.P.x[ 0 ] - 10 * ( 1 - Math.exp( - 7 * 0.475 ) ) ) < 1e-5 );

	}

} );

test( 'smoke occludes distant fragments and leaves near fragments in front', () => {

	const b = particles();
	b.spawn( 0, 2, 0, { type: 0 } );
	b.frag( 0, 2, 5, 0, 1, 0, { kind: 5 } );
	b.frag( 0, 2, -5, 0, 1, 0, { kind: 3 } );
	b.update( 0.05, still, camera );
	assert.deepEqual( [ 0, 1, 2 ].map( i => Math.floor( b.data[ i * 12 + 7 ] ) ), [ 3, 0, 4 ] );

} );

test( 'gate eases through a turn at the same rate across frame rates and resets on a new target', () => {

	let reference;
	for ( const fps of [ 30, 60, 120 ] ) {

		let x = 640;
		const hud = { camera, w: 1280, h: 720, proj: () => ( { on: true, x, y: 360 } ) };
		const sensor = { track: { position: new Vector3(), yaw: 0, len: 8 }, t: 4, lockT: 0, coastT: 0 };
		const side = trackGate( hud, sensor );
		sensor.track.yaw = Math.PI / 2;
		x = 680;
		const front = trackGate( { ...hud, gateSize: null }, sensor );
		let turning;
		for ( let i = 1; i <= fps / 10; i ++ ) {

			sensor.t = 4 + i / fps;
			turning = trackGate( hud, sensor );
			assert.equal( turning.x, x );
			assert.ok( turning.w < side.w && turning.w > front.w );

		}
		reference ??= turning.w;
		assert.ok( Math.abs( turning.w - reference ) < 1e-8 );
		sensor.track = { ...sensor.track };
		assert.equal( trackGate( hud, sensor ).w, front.w );

	}

} );

test( 'gate settles, opens on coast and disappears off screen', () => {

	const hud = { camera, w: 1280, h: 720, proj: () => ( { on: true, x: 640, y: 360 } ) };
	const sensor = { track: { position: new Vector3(), yaw: 0, len: 5 }, t: 0, lockT: 0, coastT: 0, spiCmd: new Vector3(), trackOffset: new Vector3() };
	const initial = trackGate( hud, sensor );
	sensor.t = 1;
	const held = trackGate( hud, sensor );
	assert.ok( initial.w > held.w && held.w > held.h );
	sensor.coasting = true;
	sensor.coastT = 1;
	assert.ok( trackGate( hud, sensor ).h > held.h );
	hud.proj = () => ( { on: false } );
	assert.equal( trackGate( hud, sensor ), null );

} );
