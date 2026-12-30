import test from 'node:test';
import assert from 'node:assert/strict';
import { ApacheComms } from '../src/ui/ApacheComms.js';
import { ApacheAudio } from '../src/ui/ApacheAudio.js';
import { ApacheHud } from '../src/ui/ApacheHud.js';
import { ApacheDeck } from '../src/ui/ApacheDeck.js';
import { cockpitPose } from '../src/ui/Windshield.js';
import { Sensor } from '../src/sim/Sensor.js';
import { Strike } from '../src/sim/Strike.js';
import { AH64 } from '../src/data/Platforms.js';

test( 'windshield follows the helicopter through north and banks with the turn', () => {

	const sensor = new Sensor( { platform: AH64 } );
	const a = sensor.ac;
	a.psi = -Math.PI / 2;
	a.bank = 0;
	sensor.updateAircraft( 0 );
	assert.deepEqual( cockpitPose( a ), [ 0, -1, 1, 0 ] );
	a.hdg = 359.99;
	const before = cockpitPose( a );
	a.hdg = 0.01;
	const after = cockpitPose( a );
	assert.ok( Math.abs( before[ 0 ] - after[ 0 ] ) < 0.001 );
	a.hdg = 90;
	a.bank = 1;
	const [ east, south, cos, sin ] = cockpitPose( a );
	assert.ok( east > 0.999 && Math.abs( south ) < 1e-6 );
	assert.ok( sin > 0 && cos < 1 );
	a.bank = -1;
	assert.equal( cockpitPose( a )[ 3 ], -sin );

} );

test( 'Apache attitude indicator follows left and right turns and levels with the windshield', () => {

	let degrees;
	const dial = { horizon: { setAttribute( key, value ) {

		assert.equal( key, 'transform' );
		degrees = Number( value.slice( 7, -1 ) );

	} } };
	const sensor = new Sensor( { platform: AH64 } );
	const a = sensor.ac;
	const readDial = () => {

		ApacheDeck.prototype.updateAttitude.call( dial, a );
		const [ , , cos, sin ] = cockpitPose( a );
		assert.ok( Math.abs( degrees + Math.atan2( sin, cos ) * 180 / Math.PI ) < 0.006 );

	};
	for ( const direction of [ -1, 1, 0 ] ) {

		Object.assign( a, { phase: 'runin', x: 0, z: 0, psi: 0, bank: 0 } );
		sensor.spi.set( 1500, 0, direction * 1200 );
		sensor.updateAircraft( 0.2 );
		readDial();
		assert.ok( Math.sign( degrees ) === -direction );

	}

} );

function radio() {

	const events = [], objective = { id: 'A' };
	const comms = new ApacheComms( { voice: name => events.push( name ), idle() {} } );
	const K = {
		mode: 'play', activeT: 0, time: 0, objective, permission: false,
		st: { frat: 0, civP: 0, civV: 0, civB: 0 },
		active() { return this.objective; },
		cleared() { return this.permission; },
		t() { return this.time; },
		say() {}, me() {},
	};
	const tick = time => { K.time = time; comms.update( K ); };
	tick( 0 );
	return { K, comms, tick, events };

}

test( 'crew ask once and hear the current decision, including later changes', () => {

	const { K, comms, tick, events } = radio();
	tick( 1 );
	comms.request( K );
	tick( 4 );
	tick( 5 );
	assert.deepEqual( events, [ 'request', 'deny' ] );
	K.permission = true;
	tick( 6 );
	tick( 7 );
	assert.deepEqual( events, [ 'request', 'deny', 'grant' ] );
	comms.request( K );
	K.permission = false;
	tick( 10 );
	assert.deepEqual( events.slice( -2 ), [ 'request', 'deny' ] );

} );

test( 'switching objectives cancels pending decisions and free mode stays quiet', () => {

	const { K, tick, events } = radio();
	tick( 1 );
	K.objective = { id: 'B' };
	K.activeT = 6;
	tick( 4 );
	assert.deepEqual( events, [ 'request' ] );
	tick( 7 );
	K.permission = true;
	tick( 10 );
	K.mode = 'free';
	K.permission = false;
	tick( 14 );
	assert.deepEqual( events, [ 'request', 'request', 'grant' ] );

} );

function sortie( ...refs ) {

	const fixture = radio(), { K, comms } = fixture;
	Object.assign( K, {
		app: { comms }, objs: refs.map( ( ref, i ) => ( { id: String.fromCharCode( 65 + i ), refs: [ ref ] } ) ),
		announced: 'A', msgQ: [], active: Strike.prototype.active, refAlive: Strike.prototype.refAlive, checkObjectives: Strike.prototype.checkObjectives,
	} );
	return fixture;

}

function helicopter() {

	const fixture = sortie( { alive: true } ), { K, comms } = fixture;
	Object.assign( K, {
		heli: true, sensor: new Sensor( { platform: AH64 } ), wpn: 'HF', ammo: { HF: 8, M230: 20 },
		permission: true, coolUntil: 0, tryFire: Strike.prototype.tryFire,
		outOfPosition: Strike.prototype.outOfPosition, requestTurn: Strike.prototype.requestTurn,
	} );
	comms.objective = K.active();
	comms.cleared = true;
	return fixture;

}

function gunSelection() {

	const sensor = new Sensor( { platform: AH64 } );
	const vehicle = { alive: true, position: sensor.spi.clone().set( 2, 0, 3 ) };
	const strike = Object.assign( Object.create( Strike.prototype ), {
		heli: true, sensor, wpn: 'HF', mode: 'play', loadout: [ 'HF', 'M230' ], ammo: { HF: 0, M230: 20 }, app: {},
	} );
	return { sensor, vehicle, strike };

}

test( 'selecting the Apache gun drops a coasting lock and blocks reacquisition until deselected', () => {

	const { sensor, vehicle, strike } = gunSelection();
	sensor.lock( vehicle );
	sensor.update( 0.2 );
	sensor.visible = () => false;
	sensor.update( 0.1 );
	assert.ok( sensor.coasting );
	strike.wpn = 'M230';
	assert.equal( sensor.track, null );
	assert.equal( sensor.coasting, false );
	sensor.visible = null;
	sensor.lock( vehicle );
	assert.equal( sensor.track, null );
	sensor.trackToggle( [ vehicle ] );
	assert.equal( sensor.track, null );
	sensor.slewWorld( 3, 0 );
	assert.ok( sensor.spiCmd.x > sensor.spi.x );
	strike.wpn = 'HF';
	assert.equal( sensor.track, null );
	sensor.trackToggle( [ vehicle ] );
	assert.equal( sensor.track, vehicle );

} );

test( 'switching to the gun on empty cancels pending locks and new cues visit a fixed position', () => {

	const { sensor, vehicle, strike } = gunSelection();
	sensor.cueTo( () => vehicle.position, vehicle );
	sensor.update( 0.1 );
	assert.equal( strike.tryFire(), 'empty' );
	assert.equal( strike.wpn, 'M230' );
	assert.equal( sensor.cue, null );
	sensor.cueTo( () => vehicle.position, vehicle );
	vehicle.position.x = 50;
	sensor.update( 1 );
	assert.equal( sensor.track, null );
	assert.equal( sensor.spiCmd.x, 2 );
	strike.wpn = 'HF';
	sensor.cueTo( () => vehicle.position, vehicle );
	sensor.update( 1 );
	assert.equal( sensor.track, vehicle );

} );

test( 'a blocked shot calls for one turn, repeated presses stay quiet', () => {

	for ( const weapon of [ 'HF', 'M230' ] ) {

		const { K, events } = helicopter();
		K.wpn = weapon;
		assert.equal( K.tryFire(), 'limits' );
		assert.equal( K.sensor.ac.phase, 'runin' );
		assert.equal( K.tryFire(), 'limits' );
		K.requestTurn();
		assert.deepEqual( events, [ 'around' ] );

	}

} );

test( 'manual turn waits for other speech and cancels the call if already aligned', () => {

	for ( const aligned of [ true, false ] ) {

		const { K, events, comms, tick } = helicopter();
		comms.audio.radio = {};
		K.requestTurn();
		assert.deepEqual( events, [] );
		if ( aligned ) K.sensor.losAz = () => 0;
		comms.audio.radio = null;
		tick( 1 );
		tick( 2 );
		assert.deepEqual( events, aligned ? [] : [ 'position' ] );

	}

} );

test( 'Apache keeps the laser range indication without drawing a spot on the scene', () => {

	const labels = [];
	const context = new Proxy( { fillText: text => labels.push( text ) }, { get: ( target, key ) => target[ key ] ?? ( () => {} ) } );
	const hud = new ApacheHud( { getContext: () => context } );
	hud.resize( 480, 480, 1 );
	hud.proj = () => ( { on: true, x: 240, y: 240 } );
	context.createRadialGradient = () => assert.fail( 'unexpected laser spot' );
	hud.draw( { active: true, sensor: new Sensor( { platform: AH64 } ), mode: 'IR', lasing: true } );
	assert.ok( labels.some( text => text.startsWith( 'L*' ) ) );

} );

test( 'Apache track numbers follow vehicles across reacquisition and move to the edge off screen', () => {

	const labels = [];
	const c = new Proxy( {
		fillText( text, x, y ) { labels.push( { text, x, y, color: this.fillStyle } ); },
	}, { get: ( target, key ) => target[ key ] ?? ( () => {} ) } );
	const hud = new ApacheHud( { getContext: () => c } );
	hud.resize( 480, 480, 1 );
	const { sensor, vehicle } = gunSelection();
	const second = { ...vehicle };
	hud.camera = {
		position: { x: 0, y: 300, z: 0 }, projectionMatrix: { elements: [ 1, 0, 0, 0, 0, 1 ] },
		matrixWorldInverse: { elements: [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0 ] },
	};
	const render = ( target, x = 240, y = 240 ) => {

		labels.length = 0;
		hud.proj = () => ( { on: x >= 0 && x < 480 && y >= 0 && y < 480, x, y } );
		sensor.lock( target );
		sensor.t += 1;
		hud.draw( { active: true, sensor, mode: 'IR', splash: 0, markpoints: [ { ref: target, id: 'A' } ] } );
		return labels.filter( l => [ '01', '02' ].includes( l.text ) );

	};
	const first = render( vehicle );
	assert.equal( first.length, 1 );
	assert.equal( first[ 0 ].text, '01' );
	assert.ok( first[ 0 ].y > 256 );
	assert.equal( first[ 0 ].color, '#78ef88' );
	assert.equal( render( second )[ 0 ].text, '02' );
	assert.deepEqual( render( vehicle ), first );
	const edge = render( vehicle, 780 );
	assert.equal( edge.length, 1 );
	assert.equal( edge[ 0 ].text, '01' );
	assert.ok( edge[ 0 ].x > 440 && edge[ 0 ].x < 480 );
	assert.ok( render( vehicle, 240, -100 )[ 0 ].y > 40 );
	assert.ok( render( vehicle, 240, 700 )[ 0 ].y < 460 );
	render( vehicle, 18, 18 );
	const letter = labels.find( l => l.text === 'A' );
	assert.ok( letter.x > 18 && letter.y > 8 );

} );

test( 'one report for simultaneous objectives, including the final one, waits for a free radio', () => {

	const { K, comms, events, tick } = sortie( { alive: false }, { dead: true, cache: true } );
	const captions = [];
	K.me = text => captions.push( text );
	K.checkObjectives();
	K.checkObjectives();
	assert.equal( K.active(), null );
	tick( 0.5 );
	comms.audio.radio = {};
	tick( 1 );
	assert.deepEqual( events, [] );
	comms.audio.radio = null;
	tick( 1.1 );
	assert.match( captions[ 0 ], /A, B DESTROYED/ );
	tick( 3 );
	assert.deepEqual( events, [ 'destroyed' ] );
	tick( 3.6 );
	assert.deepEqual( events, [ 'destroyed', 'goodjob' ] );
	tick( 7 );
	assert.equal( events.at( -1 ), 'complete' );

} );

test( 'no success exchange for a live, escaped or detonated objective', () => {

	const { K, events, tick } = sortie( { alive: true }, { escaped: true }, { detonated: true, escaped: true } );
	K.checkObjectives();
	tick( 1 );
	tick( 5 );
	tick( 8 );
	assert.deepEqual( events, [ 'friendly', 'request', 'deny' ] );
	assert.equal( K.active().id, 'A' );
	assert.ok( K.msgQ.some( m => m.text.includes( 'LEFT THE AREA' ) ) );
	assert.ok( K.msgQ.some( m => m.text.includes( 'REACHED ITS TARGET' ) ) );

} );

test( 'a damage warning gets a neutral acknowledgement, a later clean result gets praise', () => {

	const second = { alive: true };
	const { K, events, tick } = sortie( { alive: false }, second );
	K.st.civB ++;
	K.checkObjectives();
	tick( 0.9 );
	tick( 3.5 );
	assert.deepEqual( events, [ 'destroyed', 'copy' ] );
	K.time = 12;
	second.alive = false;
	K.checkObjectives();
	tick( 13 );
	tick( 16 );
	assert.deepEqual( events.slice( -2 ), [ 'confirmed', 'roger' ] );

} );

test( 'each burst gets at most one current result, and partial damage is never a miss', () => {

	const { K, events, comms, tick } = helicopter();
	const vehicle = K.active().refs[ 0 ];
	const first = comms.beginShot( K, true );
	const second = comms.beginShot( K, true );
	assert.equal( comms.outcome( K, first, false ), undefined );
	assert.equal( comms.outcome( K, second, false ), 'miss' );
	assert.equal( comms.outcome( K, second, false ), undefined );
	tick( 3 );
	const third = comms.beginShot( K, false );
	vehicle.dmg = 0.25;
	assert.equal( comms.outcome( K, third, false ), 'partial' );
	tick( 6 );
	vehicle.speed = 7;
	for ( let i = 0; i < 3; i ++ ) {

		comms.outcome( K, comms.beginShot( K, true ), false );
		tick( 9 + i * 3 );

	}
	assert.deepEqual( events, [ 'keepfire', 'partial', 'continuefire' ] );

} );

test( 'Hammer distinguishes gun damage from a complete miss and spaces out follow-ups', () => {

	const { K, events, comms, tick } = helicopter();
	const burst = comms.beginShot( K, true );
	K.active().refs[ 0 ].dmg = 0.4;
	assert.equal( comms.outcome( K, burst, false ), 'partial' );
	tick( 3 );
	comms.outcome( K, comms.beginShot( K, true ), false );
	tick( 6 );
	assert.deepEqual( events, [ 'goodhits' ] );
	tick( 10 );
	comms.outcome( K, comms.beginShot( K, true ), false );
	tick( 13 );
	assert.deepEqual( events, [ 'goodhits', 'keepfire' ] );

} );

test( 'a missed missile prompts another pass even when the selected weapon has changed', () => {

	const { K, events, comms, tick } = helicopter();
	const captions = [];
	K.say = ( who, text ) => captions.push( [ who, text ] );
	const shot = comms.beginShot( K, false );
	K.wpn = 'M230';
	comms.outcome( K, shot, false );
	tick( 2 );
	assert.deepEqual( captions, [ [ 'HAMMER', 'SABER, MISSILE MISSED. COME AROUND AND RE-ENGAGE.' ] ] );
	tick( 10 );
	comms.outcome( K, comms.beginShot( K, false ), false );
	tick( 12 );
	assert.deepEqual( events, [ 'comeagain', 'reattack' ] );

} );

test( 'Hammer never asks for another shot after loss of clearance, casualties or empty stores', () => {

	for ( const gun of [ true, false ] ) {

		const { K, events, comms, tick } = helicopter();
		const shot = comms.beginShot( K, gun );
		K.st.civV ++;
		tick( 1 );
		comms.outcome( K, shot, false );
		tick( 3 );
		assert.deepEqual( events, [] );
		comms.outcome( K, comms.beginShot( K, gun ), false );
		K.permission = false;
		tick( 5 );
		tick( 6 );
		assert.deepEqual( events, [ 'deny' ] );
		K.permission = true;
		tick( 9 );
		K.ammo[ gun ? 'M230' : 'HF' ] = 0;
		comms.outcome( K, comms.beginShot( K, gun ), false );
		tick( 11 );
		assert.deepEqual( events, [ 'deny', 'grant', 'intact' ] );

	}

} );

test( 'controls stay silent while warnings and engagement decisions still play', () => {

	const { K, events, comms, tick } = helicopter();
	K.app.mode = 'IR';
	K.app.pol = 0;
	tick( 0 );
	K.app.pol = 1;
	tick( 0.1 );
	tick( 0.3 );
	K.sensor.zoomStep( 1 );
	tick( 6 );
	K.sensor.zoomStep( - 1 );
	tick( 6.1 );
	tick( 6.5 );
	K.wpn = 'M230';
	tick( 12 );
	tick( 12.3 );
	K.burst = 10;
	tick( 18 );
	tick( 18.3 );
	K.wpn = 'HF';
	tick( 24 );
	tick( 24.3 );
	K.app.mode = 'EO';
	tick( 30 );
	tick( 30.3 );
	assert.deepEqual( events, [] );
	comms.queue( K, 'warning', 'near' );
	tick( 31 );
	K.permission = false;
	tick( 32 );
	assert.deepEqual( events, [ 'near', 'deny' ] );

} );

test( 'tracking interruptions, loss and reacquisition stay silent', () => {

	const { K, events, tick } = helicopter();
	K.sensor.track = { alive: true };
	tick( 0 );
	for ( let t = 1; t <= 60; t += 5 ) {

		K.sensor.coastT = 1.5;
		tick( t );
		K.sensor.coastT = 0;
		tick( t + 2 );

	}
	assert.deepEqual( events, [] );
	K.sensor.track = null;
	K.sensor.lostT = 64;
	tick( 64 );
	tick( 64.3 );
	K.sensor.track = { alive: true };
	tick( 70 );
	tick( 70.3 );
	assert.deepEqual( events, [] );

} );

test( 'pilot acknowledges the turn after the order finishes and skips obsolete replies', () => {

	for ( const complete of [ false, true ] ) {

		const { K, comms, tick, events } = helicopter(), captions = [];
		K.say = ( who, text ) => captions.push( [ who, text ] );
		K.requestTurn( true );
		comms.audio.radio = {};
		tick( 3 );
		assert.deepEqual( events, [ 'around' ] );
		assert.deepEqual( captions, [] );
		comms.audio.radio = null;
		if ( complete ) K.sensor.ac.phase = 'orbit';
		tick( 3.2 );
		tick( 4 );
		assert.deepEqual( events, complete ? [ 'around' ] : [ 'around', 'turning' ] );
		assert.deepEqual( captions, complete ? [] : [ [ 'PILOT', 'COPY, COMING AROUND.' ] ] );

	}

} );

test( 'a delayed miss is dropped when the objective is destroyed', () => {

	const { K, events, comms, tick } = helicopter();
	const shot = comms.beginShot( K, false );
	comms.outcome( K, shot, false );
	K.active().refs[ 0 ].alive = false;
	K.checkObjectives();
	tick( 1 );
	tick( 3.6 );
	assert.deepEqual( events, [ 'destroyed', 'goodjob' ] );

} );

test( 'the radio subtitle follows the speaker and waits for the channel to open', () => {

	const { K, events, comms, tick } = helicopter();
	const captions = [];
	K.me = text => captions.push( [ 'SABER', text ] );
	K.say = ( who, text ) => captions.push( [ who, text ] );
	comms.audio.radio = {};
	comms.outcome( K, comms.beginShot( K, true ), false );
	tick( 1 );
	assert.deepEqual( captions, [] );
	comms.audio.radio = null;
	tick( 2 );
	assert.deepEqual( events, [ 'keepfire' ] );
	assert.deepEqual( captions, [ [ 'HAMMER', 'SABER, TARGET STILL UP. KEEP FIRING.' ] ] );
	comms.outcome( K, comms.beginShot( K, false ), true );
	tick( 5 );
	assert.deepEqual( captions.at( -1 ), [ 'HAMMER', 'COPY THE HIT. TASKING UNCHANGED.' ] );

} );

test( 'rotor sound rises during a bank and ducks under the radio', () => {

	const audio = new ApacheAudio();
	audio.active = true;
	audio.ctx = { currentTime: 1 };
	const param = () => ( { setTargetAtTime( value ) { this.value = value; } } );
	const cabin = audio.rotors.cabin = { level: param(), playbackRate: param() };
	audio.flight( { bank: 0 } );
	const level = cabin.level.value;
	audio.ctx.currentTime ++;
	audio.flight( { bank: 1 } );
	assert.ok( cabin.level.value > level );
	audio.radio = {};
	audio.ctx.currentTime ++;
	audio.flight( { bank: 1 } );
	assert.ok( cabin.level.value < level );

} );

test( 'background chatter yields immediately to the main radio', () => {

	const audio = new ApacheAudio(), plays = [];
	audio.ctx = { currentTime: 25 };
	audio.active = true;
	audio.play = name => {

		plays.push( name );
		return { buffer: { duration: 2 }, fadeOut: () => plays.push( 'fade' ) };

	};
	audio.idle();
	assert.match( plays[ 0 ], /^(net0|net2|base2|base8|base9|base10|crew3)$/ );
	assert.ok( ! audio.radio );
	audio.voice( 'grant' );
	assert.equal( audio.exchange.length, 0 );
	audio.ctx.currentTime = 100;
	audio.background = null;
	audio.idle();
	assert.deepEqual( plays.slice( 1 ), [ 'fade', 'grant' ] );

} );

test( 'Apache background exchanges play once, leave quiet gaps and respect the radio setting', () => {

	const audio = new ApacheAudio(), plays = [];
	audio.active = true;
	audio.ctx = { currentTime: 10 };
	const volume = audio.chatterVolume;
	audio.play = ( name, level ) => {

		assert.ok( level * audio.chatterVolume > 0 && level * audio.chatterVolume < 0.06 );
		plays.push( name );

	};
	audio.idle();
	assert.equal( plays.length, 0 );
	audio.setChatterVolume( 0 );
	audio.ctx.currentTime = 50;
	audio.idle();
	assert.equal( plays.length, 0 );
	audio.setChatterVolume( volume );
	for ( let i = 0; i < 30; i ++ ) {

		audio.ctx.currentTime += 60;
		audio.idle();
		if ( ! audio.exchange.length && audio.conversations.length ) assert.ok( audio.nextChatter >= audio.ctx.currentTime + 26 );

	}
	assert.deepEqual( plays.sort(), [ 'base10', 'base2', 'base3', 'base8', 'base9', 'crew2', 'crew3', 'net0', 'net1', 'net2', 'net3' ] );

} );

test( 'gun bursts interrupt distant chatter and lower the cabin until the burst ends', () => {

	const audio = new ApacheAudio();
	let faded = false, level = 0;
	audio.active = true;
	audio.ctx = { currentTime: 40 };
	audio.background = { fadeOut() { faded = true; } };
	audio.rotors.rotor = { level: { setTargetAtTime( v ) { level = v; } } };
	audio.exchange = [ 'crew3' ];
	audio.burst( 20, 0.096 );
	audio.flight( {} );
	assert.ok( faded && ! audio.exchange.length && level < 0.12 );
	assert.ok( audio.nextChatter > 54 );
	audio.background = null;
	audio.ctx.currentTime = 43;
	audio.flight( {} );
	assert.equal( level, 0.28 );

} );

test( 'bursts vary consecutive hits, preserve round timing and settle once', () => {

	const audio = new ApacheAudio(), plays = [];
	audio.play = ( name, level, delay ) => { plays.push( { name, delay } ); };
	audio.burst( 0, 0.096 );
	assert.equal( plays.length, 0 );
	for ( const count of [ 1, 3, 20, 50 ] ) {

		plays.length = 0;
		audio.burst( count, 0.096 );
		assert.equal( plays.length, count + 1 );
		assert.deepEqual( plays[ 0 ], { name: 'cannon-0', delay: 0 } );
		for ( let i = 1; i < count; i ++ ) {

			assert.match( plays[ i ].name, /^cannon-[1-5]$/ );
			assert.notEqual( plays[ i ].name, plays[ i - 1 ].name );
			assert.equal( plays[ i ].delay, i * 0.096 );

		}
		assert.deepEqual( plays.at( -1 ), { name: 'cannon-stop', delay: ( count - 1 ) * 0.096 + 0.082 } );

	}

} );

test( 'launch includes the rifle call', () => {

	const audio = new ApacheAudio(), plays = [];
	audio.play = ( name, level, delay = 0 ) => { plays.push( [ name, delay ] ); };
	audio.missile();
	assert.deepEqual( plays, [ [ 'rifle', 0 ], [ 'launch', 0.38 ] ] );

} );

