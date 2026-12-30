import test from 'node:test';
import assert from 'node:assert/strict';
import { ApacheAudio } from '../src/ui/ApacheAudio.js';
import { GroundStation } from '../src/ui/GroundStation.js';
import { Sensor } from '../src/sim/Sensor.js';
import { ZoomWheel } from '../src/ui/ZoomWheel.js';
import { MQ9, AH64 } from '../src/data/Platforms.js';

test( 'station keeps control changes and track loss silent in full video', () => {

	const calls = [];
	const audio = new ApacheAudio( { ground: true } );
	for ( const name of [ 'day', 'thermal', 'white', 'black', 'lock', 'manual', 'lost' ] ) audio.samples[ name ] = {};
	audio.voice = name => calls.push( name );
	const sensor = new Sensor( { platform: MQ9 } );
	const station = Object.assign( Object.create( GroundStation.prototype ), { audio, visible: false } );
	const tick = ( mode = 'IR', pol = 0 ) => station.update( { mode, pol, sensor } );
	tick();
	tick( 'EO' );
	tick( 'EO' );
	tick();
	tick( 'IR', 1 );
	audio.radio = {};
	tick();
	audio.radio = null;
	sensor.track = {};
	tick();
	sensor.track = null;
	sensor.lostT = sensor.t;
	tick();
	audio.setVolume( 0 );
	tick( 'EO' );
	assert.deepEqual( calls, [] );

} );

test( 'MQ-9 is quiet by default and optional side conversations never loop', () => {

	const audio = new ApacheAudio( { ground: true } ), played = [];
	audio.ctx = { currentTime: 0, resume() {} };
	audio.play = name => { played.push( name ); };
	audio.setActive( true );
	assert.deepEqual( played, [] );
	for ( let i = 0; i < 40; i ++ ) {

		audio.ctx.currentTime += 20;
		audio.idle();

	}
	assert.deepEqual( played, [] );
	audio.setChatterVolume( 0.3 );
	audio.setActive( false );
	audio.setActive( true );
	audio.ctx.currentTime += 59;
	audio.idle();
	assert.deepEqual( played, [] );
	for ( let i = 0; i < 30; i ++ ) {

		const before = played.length;
		audio.ctx.currentTime += 15;
		audio.idle();
		if ( played.length > before && ! audio.exchange.length ) assert.ok( audio.nextChatter >= audio.ctx.currentTime + 60 );

	}
	assert.deepEqual( played.sort(), [ 'base10', 'net0', 'net1' ] );
	audio.setActive( false );
	audio.setActive( true );
	audio.ctx.currentTime += 90;
	audio.idle();
	assert.equal( played.length, 3 );

} );

test( 'station only voices current events, groups duplicate reports and prioritizes warnings', () => {

	const audio = new ApacheAudio( { ground: true } ), played = [];
	const station = Object.assign( Object.create( GroundStation.prototype ), {
		app: { strike: { mode: 'play' } }, audio, lastCall: new Map(),
	} );
	audio.active = true;
	audio.ctx = { currentTime: 0 };
	audio.play = name => { played.push( name ); return { buffer: { duration: 2 }, fadeOut() {} }; };
	for ( const clip of [ 'deny', 'rifle', 'confirmed', 'destroyed', 'civ', 'escaped' ] ) audio.samples[ clip ] = {};
	station.call( 'deny' );
	audio.radio = null;
	audio.ctx.currentTime = 10;
	station.call( 'deny' );
	station.call( 'rifle' );
	station.call( 'escaped' );
	audio.radio = null;
	audio.ctx.currentTime = 20;
	station.call( 'confirmed' );
	audio.radio = null;
	station.call( 'confirmed' );
	audio.ctx.currentTime = 36;
	station.call( 'confirmed' );
	station.call( 'civ' );
	audio.radio = null;
	audio.setVolume( 0 );
	station.call( 'escaped' );
	audio.setVolume( 0.7 );
	station.app.strike.mode = 'free';
	station.call( 'escaped' );
	assert.deepEqual( played, [ 'deny', 'rifle', 'confirmed', 'destroyed', 'civ' ] );

} );

test( 'both channels on each aircraft step directly between named fields of view', () => {

	for ( const platform of [ MQ9, AH64 ] ) {

		const sensor = new Sensor( { platform } );
		assert.equal( sensor.fov, platform.fovs.IR[ 1 ] );
		for ( const mode of [ 'IR', 'EO' ] ) {

			sensor.useFovs( mode );
			const stages = platform.fovs[ mode ];
			while ( sensor.zoomIndex > 0 ) sensor.zoomStep( - 1 );
			sensor.update( 0.4 );
			sensor.zoomStep( - 1 );
			assert.equal( sensor.focus, 0 );
			assert.equal( sensor.fov, stages[ 0 ] );
			for ( let i = 1; i < stages.length; i ++ ) {

				sensor.zoomStep( 1 );
				assert.equal( sensor.fov, stages[ i ] );
				assert.equal( sensor.fovName(), platform.fovNames[ mode ][ i ] );
				assert.ok( sensor.focus > 0 );
				for ( let frame = 0; frame < 16; frame ++ ) {

					sensor.update( 1 / 60 );
					assert.equal( sensor.fov, stages[ i ] );

				}
				assert.equal( sensor.focus, 0 );

			}
			sensor.zoomStep( 1 );
			assert.equal( sensor.fov, stages.at( - 1 ) );
			assert.equal( sensor.focus, 0 );

		}

	}

} );

test( 'wheel notches are independent, trackpad momentum is grouped and reversing steps back', () => {

	const wheel = new ZoomWheel();
	let t = 0;
	const scroll = ( deltaY, deltaMode = 0 ) => wheel.step( { deltaY, deltaMode, timeStamp: t += 10 } );
	assert.deepEqual( [ - 100, - 100, 100, 0 ].map( d => scroll( d ) ), [ 1, 1, - 1, 0 ] );
	assert.equal( scroll( 1, 1 ), - 1 );
	assert.deepEqual( [ - 6, - 12, - 18, - 24, - 20, - 8, - 3 ].map( d => scroll( d ) ), [ 0, 0, 1, 0, 0, 0, 0 ] );
	assert.equal( scroll( 35 ), - 1 );
	t += 200;
	assert.equal( scroll( 35 ), - 1 );
	assert.deepEqual( [ - 6, - 25, - 90, - 112, - 45 ].map( d => scroll( d ) ), [ 0, 0, 1, 0, 0 ] );

} );

test( 'station meter follows audio peaks and clears on mute or pause', () => {

	const audio = new ApacheAudio( { ground: true } );
	let peak = 0;
	audio.wave = new Float32Array( 32 );
	audio.meter = { getFloatTimeDomainData( samples ) { samples[ 2 ] = - peak; } };
	audio.active = true;
	assert.equal( audio.signal(), 0 );
	peak = 0.1;
	assert.equal( audio.signal(), 4 );
	peak = 1.2;
	assert.equal( audio.signal(), 6 );
	audio.setVolume( 0 );
	assert.equal( audio.signal(), 0 );
	audio.setVolume( 0.7 );
	audio.setActive( false );
	assert.equal( audio.signal(), 0 );

} );
