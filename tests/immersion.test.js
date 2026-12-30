import test from 'node:test';
import assert from 'node:assert/strict';
import { cabinPose } from '../src/ui/ApacheDeck.js';
import { ApacheAudio } from '../src/ui/ApacheAudio.js';
import { junctionSpeed } from '../src/sim/Traffic.js';
import { People } from '../src/sim/People.js';
import { Weather, weatherModes } from '../src/sim/Weather.js';
import { THEATRES } from '../src/data/Theatres.js';
import { highlights } from '../src/ui/FeedRecorder.js';

test( 'weather stays bounded across cities and presets without a wall clock', () => {

	for ( const city of Object.values( THEATRES ) ) for ( const mode of Object.keys( weatherModes ) ) {

		const wx = new Weather( mode );
		for ( let t = 0; t <= 200; t += 2 ) {

			wx.update( t, 2, city, 6.3 );
			for ( const v of [ wx.wet, wx.cloud, wx.rain, wx.dust, wx.fog, wx.obscurity ] ) assert.ok( v >= 0 && v <= 1 );
			assert.ok( wx.wind > 0 && wx.wind < 20 );
			if ( mode === 'clear' ) assert.equal( wx.obscurity, 0 );

		}

	}
	assert.equal( new Weather( 'unknown' ).mode, 'dynamic' );

} );

test( 'rain leaves wet roads that dry gradually and pause with the simulation', () => {

	const wx = new Weather( 'rain' );
	wx.update( 0, 0, THEATRES.herat, 11 );
	assert.ok( wx.wet > 0.9 );
	const wet = wx.wet;
	wx.mode = 'clear';
	wx.update( 0, 0, THEATRES.herat, 11 );
	assert.equal( wx.wet, wet );
	wx.update( 1, 1, THEATRES.herat, 11 );
	assert.ok( wx.wet < wet && wx.wet > wet * 0.9 );
	wx.update( 180, 179, THEATRES.herat, 11 );
	assert.ok( wx.wet < 0.02 );

} );

test( 'dynamic conditions vary with city and time of day', () => {

	const peak = ( city, hour ) => {

		const wx = new Weather( 'dynamic' ), labels = new Set();
		for ( let t = 0; t < 180; t ++ ) {

			wx.update( t, 1, city, hour );
			labels.add( wx.label );

		}
		return labels;

	};
	const tropical = peak( THEATRES[ 'panama-city' ], 11 );
	assert.ok( tropical.has( 'Rain' ) && tropical.has( 'Clear' ) );
	assert.ok( peak( THEATRES.raqqa, 11 ).has( 'Dust' ) );
	assert.ok( peak( THEATRES.raqqa, 6.3 ).has( 'Fog' ) );

} );

test( 'replay marks changes only and prioritizes an objective over its impact', () => {

	const start = { shots: 0, rounds: 0, done: 0, channel: 'EO', weather: 'Clear' };
	assert.equal( highlights( null, start ), 'Start' );
	assert.equal( highlights( start, { ...start } ), '' );
	for ( const [ change, expected ] of [
		[ { channel: 'WHOT' }, 'WHOT' ], [ { weather: 'Dust' }, 'Dust' ], [ { shots: 1 }, 'Release' ],
		[ { rounds: 10 }, 'Burst' ], [ { impact: 12 }, 'Impact' ], [ { impact: 12, done: 1 }, 'Objective' ],
	] ) assert.equal( highlights( start, { ...start, ...change } ), expected );

} );

test( 'window light moves with heading, fades at night, and head motion stays small', () => {

	const sun = { x: 0.85, y: 0.5, z: 0 };
	const north = cabinPose( { hdg: 0 }, 0, 0, false, sun );
	const south = cabinPose( { hdg: 180 }, 0, 0, false, sun );
	assert.ok( north.sunX > 50 && south.sunX < 50 );
	assert.equal( cabinPose( { hdg: 90 }, 0, 0, false, { ...sun, y: -0.2 } ).strength, 0 );
	for ( const bank of [ -1, 0, 1 ] ) for ( let t = 0; t < 8; t += 0.017 ) {

		const pose = cabinPose( { hdg: t * 35, bank }, t, 0.35, true, sun );
		assert.ok( Math.abs( pose.x ) < 4.5 && Math.abs( pose.y ) < 2.3 );

	}

} );

test( 'cross streets have independent phases and approaching traffic slows smoothly', () => {

	const to = { x: 0, z: 0 };
	const east = { from: { x: -50, z: 0 }, to };
	const south = { from: { x: 0, z: -50 }, to };
	assert.equal( junctionSpeed( east, 0, 0, 10 ), 0 );
	assert.equal( junctionSpeed( south, 0, 0, 10 ), 10 );
	assert.equal( junctionSpeed( east, 13, 0, 10 ), 10 );
	assert.equal( junctionSpeed( south, 13, 0, 10 ), 0 );
	assert.ok( junctionSpeed( east, 0, 4, 10 ) < junctionSpeed( east, 0, 10, 10 ) );
	assert.equal( junctionSpeed( east, 0, 28, 10 ), 10 );

} );

test( 'shop visitors enter, spend time indoors and walk back outside', () => {

	const path = [ { x: 1, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 2 } ];
	const p = {
		group: { visible: true, rotation: {} }, model: { update() {} }, alive: true, yaw: 0, position: { ...path[ 0 ] },
		behaviour: 'idle', shop: { path, wait: 0, phase: 'outside' },
	};
	const actors = Object.assign( Object.create( People.prototype ), { people: [ p ], rand: () => 0, play: () => true } );
	for ( let i = 0; i < 50; i ++ ) actors.update( 0.1 );
	assert.equal( p.group.visible, false );
	assert.equal( actors.near( 2, 2, 5 ).length, 0 );
	for ( let i = 0; i < 175; i ++ ) actors.update( 0.1 );
	assert.equal( p.group.visible, true );
	assert.equal( p.shop, null );
	assert.equal( p.behaviour, 'idle' );
	assert.ok( Math.hypot( p.position.x - 1, p.position.z ) < 0.61 );

} );

test( 'station room tone resumes once without starting rotor or radio audio', () => {

	const audio = new ApacheAudio( { ground: true } ), plays = [];
	audio.ctx = { currentTime: 0, resume() {} };
	audio.samples.station = {};
	audio.play = name => { plays.push( name ); return {}; };
	audio.setActive( true );
	audio.startRoom();
	audio.setActive( false );
	audio.setActive( true );
	assert.deepEqual( plays, [ 'station', 'station' ] );
	assert.equal( audio.chatterVolume, 0 );

} );
