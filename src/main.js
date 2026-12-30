import { App, TIMES } from './App.js';
import { PEOPLE_TASKING } from './sim/Strike.js';
import { assignments } from './sim/Dispatch.js';
import { WEAPONS } from './data/Weapons.js';
import { PLATFORMS } from './data/Platforms.js';
import { TEDAC } from './ui/Tedac.js';
import { GroundStation } from './ui/GroundStation.js';
import { FeedRecorder } from './ui/FeedRecorder.js';
import { ZoomWheel } from './ui/ZoomWheel.js';
import { ApacheDeck } from './ui/ApacheDeck.js';
import { ApacheAudio } from './ui/ApacheAudio.js';
import { ApacheComms } from './ui/ApacheComms.js';
import { THEATRES } from './data/Theatres.js';
import { SCENARIOS, saveMission } from './data/Scenarios.js';
import { decorateChoices, previewCity } from './ui/MissionMenu.js';
import { weatherModes } from './sim/Weather.js';

// Page wiring: the brief / pause / debrief cards, the operator buttons, keyboard, mouse (drag to slew,
// click a vehicle to track it, click the ground to slew there, wheel to zoom). The Apache: the TEDAC in the
// cockpit (Tedac.js: the rendered unit, its screen is #view; its keys, rockers and knobs are controls).
const $ = ( id ) => document.getElementById( id );
const app = new App();
const initialCity = app.mission.theatre;
let chosenTime = app.qs.get( 'time' );
if ( ! Object.hasOwn( TIMES, chosenTime ) ) chosenTime = 'night';
app.settings.timeOfDay = TIMES[ chosenTime ];
const viewEl = $( 'view' );
const cockpit = app.platform.hud === 'tads';
let focused = false;
const audio = new ApacheAudio( { ground: ! cockpit } );
app.recording = new FeedRecorder( app, pause, audio );
for ( const select of [ $( 'weatherMode' ), $( 'pauseWeather' ) ] ) {

	for ( const [ key, name ] of Object.entries( weatherModes ) ) select.add( new Option( name, key ) );
	select.value = app.weather.mode;
	select.onchange = () => {

		app.weather.mode = $( 'weatherMode' ).value = $( 'pauseWeather' ).value = select.value;
		if ( ! app.active && ! app.paused ) app.weather.started = false;

	};

}
$( 'autoReplay' ).checked = ! $( 'autoReplay' ).disabled && app.qs.get( 'replay' ) === '1';
if ( ! cockpit ) {

	app.station = new GroundStation( app, audio, resize );
	$( 'expandVideo' ).onclick = $( 'restoreStation' ).onclick = toggleFocus;
	$( 'hudColor' ).onclick = cycleColor;
	$( 'audioLabel' ).textContent = 'STATION AUDIO';

}
document.body.classList.toggle( 'cockpit', cockpit );
document.body.classList.toggle( 'rescue', app.scenarioId === 'rescue' );
$( 'cockpit' ).hidden = ! cockpit;
layout();

// Fit the square TEDAC between the two instruments and keep its glass aligned.
function layout() {

	if ( ! cockpit ) return app.station.layout( focused );
	const W = window.innerWidth, H = window.innerHeight;
	const width = Math.min( W, H * 1.93 ), height = Math.min( H, width * 0.7 );
	const portrait = W < H * 1.12;
	const deckTop = portrait ? H - height - 98 : ( H - height ) / 2;
	Object.assign( $( 'deck' ).style, { width: width + 'px', height: height + 'px', top: deckTop + 'px' } );
	const size = focused ? Math.min( W * 1.08, ( H - 64 ) * 1.14 ) :
		portrait ? Math.min( W * 1.05, ( deckTop + height * 0.28 ) * 1.04 ) : Math.min( width * 0.493, height * 0.88 );
	const left = ( W - size ) / 2;
	const top = focused ? ( H - 64 - size ) / 2 : portrait ? Math.max( 10, deckTop + height * 0.28 - size * 0.93 ) : deckTop + height * 0.545 - size / 2;
	Object.assign( $( 'tedacImg' ).style, { left: left + 'px', top: top + 'px', width: size + 'px', height: size + 'px' } );
	Object.assign( $( 'tedacKeys' ).style, { left: left + 'px', top: top + 'px', width: size + 'px', height: size + 'px' } );
	const [ x0, y0, x1, y1 ] = TEDAC.screen;
	Object.assign( viewEl.style, { inset: 'auto', left: ( left + x0 * size ) + 'px', top: ( top + y0 * size ) + 'px', width: ( ( x1 - x0 ) * size ) + 'px', height: ( ( y1 - y0 ) * size ) + 'px' } );
	document.body.classList.toggle( 'focused', focused );
	$( 'instruments' ).inert = focused;
	$( 'app' ).style.setProperty( '--deck-width', width + 'px' );
	$( 'exitFocus' ).hidden = ! focused;
	$( 'bFocus' ).querySelector( '.v' ).textContent = focused ? 'EXIT' : 'ZOOM';
	$( 'bFocus' ).title = focused ? 'Return to the Apache cockpit (Z)' : 'Enlarge the center display (Z)';

}

$( 'volumeRow' ).hidden = false;
const chatter = $( 'chatterVolume' );
const chatterKey = cockpit ? 'radio.chatterVolume' : 'mq9.chatterVolume';
chatter.value = String( audio.chatterVolume * 100 );
try {

	chatter.value = localStorage.getItem( chatterKey ) ?? chatter.value;

} catch { /* storage unavailable */ }
function syncChatter() {

	audio.setChatterVolume( Number( chatter.value ) / 100 );
	$( 'chatterLevel' ).textContent = Number( chatter.value ) ? chatter.value + '%' : 'OFF';

}
syncChatter();
chatter.oninput = () => {

	syncChatter();
	try {

		localStorage.setItem( chatterKey, chatter.value );

	} catch { /* storage unavailable */ }

};
let previous = 70;
$( 'volume' ).oninput = () => {

	const n = Number( $( 'volume' ).value );
	if ( n ) previous = n;
	audio.setVolume( n / 100 );
	$( 'level' ).textContent = n + '%';

};
$( 'stationMute' ).onclick = () => {

	const v = $( 'volume' );
	v.value = Number( v.value ) ? 0 : previous;
	v.oninput();
	app.station.sync();

};
document.addEventListener( 'pointerdown', e => {

	if ( e.target.closest( '#instruments button, #tedacKeys button, #controls button, #stationHeader button, #stationRail button, #restoreStation' ) ) audio.play( 'switch', 0.13 );

} );

// the TEDAC's controls: a hotspot over each key, rocker half and knob half of the rendered unit
if ( cockpit ) {

	app.comms = new ApacheComms( audio );
	$( 'bComms' ).hidden = false;
	$( 'bComms' ).onclick = requestClearance;
	$( 'bFocus' ).hidden = false;
	$( 'bFocus' ).onclick = $( 'exitFocus' ).onclick = toggleFocus;
	$( 'apacheHelp' ).hidden = false;
	if ( app.scenarioId === 'rescue' ) $( 'apacheHelp' ).textContent = 'Press V to cycle beacons or find the clinic van. Press Z to enlarge the center display.';
	window.addEventListener( 'keyup', e => {

		if ( e.code === 'KeyI' ) document.body.classList.remove( 'showKeys' );

	} );
	window.addEventListener( 'blur', () => document.body.classList.remove( 'showKeys' ) );
	app.deck = new ApacheDeck( app, {
		mode: () => $( 'bMode' ).click(), pol: () => $( 'bPol' ).click(),
		in: () => $( 'bIn' ).click(), out: () => $( 'bOut' ).click(),
		weapon: switchWeapon, burst: cycleBurst, track, run: runIn, focus: toggleFocus,
		cue: () => app.strike.cue(), request: requestClearance, menu: () => pause( true ),
		volume: delta => {

			const v = $( 'volume' );
			v.value = delta ? Number( v.value ) + delta : Number( v.value ) ? 0 : previous;
			v.oninput();
			app.deck.system = 'COM';

		},
	} );
	$( 'tedacImg' ).src = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + TEDAC.image;
	for ( const k of TEDAC.controls ) {

		const b = document.createElement( 'button' );
		b.type = 'button';
		b.dataset.key = k.id;
		b.title = k.title;
		b.setAttribute( 'aria-label', k.title );
		const [ x, y, w, h ] = k.box;
		Object.assign( b.style, { left: ( ( x - w / 2 ) * 100 ) + '%', top: ( ( y - h / 2 ) * 100 ) + '%', width: ( w * 100 ) + '%', height: ( h * 100 ) + '%' } );
		$( 'tedacKeys' ).append( b );

	}

}

let mode = 'brief'; // brief | play | pause | debrief | free
let uiTimer;

function toggleFocus() {

	focused = ! focused;
	resize();

}

function requestClearance() {

	if ( cockpit && mode === 'play' ) {

		if ( app.strike.rescue ) return app.strike.cue();
		app.comms.request( app.strike );
		app.deck.system = 'COM';
		syncUI();

	}

}

function pulses( id, code ) {

	const row = $( id );
	if ( row.dataset.code === code ) return;
	row.dataset.code = code;
	row.setAttribute( 'aria-label', [ ...code ].map( bit => bit === '1' ? 'long' : 'short' ).join( ' ' ) );
	row.replaceChildren();
	for ( let i = 0; i < 4; i ++ ) {

		const pulse = document.createElement( 'i' );
		pulse.className = i >= code.length ? 'waiting' : code[ i ] === '0' ? 'short' : 'long';
		row.append( pulse );

	}

}

function dispatchAction() {

	if ( mode !== 'play' ) return;
	const k = app.strike;
	if ( k.rescue ) k.cue();
	else k.assignment?.visit( k );
	$( 'dispatchAction' ).blur();
	syncUI();

}
$( 'dispatchAction' ).onclick = dispatchAction;

function syncDispatch( k ) {

	const box = $( 'dispatch' ), a = k.assignment, r = k.rescue;
	box.hidden = mode !== 'play' || ( ! a && ! r );
	if ( box.hidden ) return;
	let action;
	$( 'codes' ).hidden = ! r || r.phase !== 'search' || r.finished;
	if ( r ) {

		const ch = r.current, search = r.phase === 'search';
		box.dataset.state = r.remaining < 20 ? 'urgent' : 'open';
		$( 'dispatchTitle' ).textContent = search ? 'Lost signal' : 'Clinic relay';
		$( 'dispatchStatus' ).textContent = Math.ceil( r.remaining ) + 's';
		$( 'station' ).textContent = 'VAN ' + ch.id;
		pulses( 'wanted', r.team.code );
		pulses( 'received', ch.code.slice( 0, Math.floor( ch.scan ) ) );
		$( 'dispatchProgress' ).value = search ? ch.scan / 4 : r.contact / 16;
		$( 'dispatchHint' ).textContent = r.finished ? ( r.success ? 'Team safe. Link restored.' : 'Battery depleted.' ) :
			r.phase === 'switch' ? 'Relay down! Switch SENSOR to ' + r.required :
			search && ch.rejected ? 'Wrong code. Try another van.' :
			search && ch.scan === 4 ? 'Match? Press SEND or Space.' :
			! r.receiving ? 'Use CUE to center the beacon.' :
			search ? 'Receiving four pulses…' : 'Keep contact · ' + Math.ceil( 16 - r.contact ) + 's left';
		action = r.finished ? null : search ? 'Next van' : 'Find van';

	} else {

		box.dataset.state = a.state;
		$( 'dispatchTitle' ).textContent = a.title;
		$( 'dispatchHint' ).textContent = a.hint;
		$( 'dispatchStatus' ).textContent = a.bonus ? '+500' : a.state === 'closed' ? 'CLOSED' :
			k.scenario === 'convoy' && k.t() < k.departure ? Math.ceil( k.departure - k.t() ) + 's' : 'BONUS';
		$( 'dispatchProgress' ).value = a.progress;
		action = a.action;

	}
	$( 'dispatchAction' ).hidden = ! action;
	if ( action ) $( 'dispatchAction' ).textContent = action + '  ·  J';

}

function syncUI() {

	const K = app.strike;
	$( 'vMode' ).textContent = app.mode;
	$( 'vPol' ).textContent = app.pol ? 'BHT' : 'WHT';
	$( 'bTrk' ).setAttribute( 'aria-pressed', app.sensor && app.sensor.track ? 'true' : 'false' );
	const manual = !! app.sensor?.manualOnly;
	$( 'bTrk' ).disabled = manual;
	$( 'vTrk' ).textContent = manual ? 'MAN' : app.sensor?.coasting ? 'COAST' : app.sensor?.track ? 'LOCK' : 'TRK';
	if ( cockpit ) {

		$( 'tedacKeys' ).querySelector( '[data-key="star"]' ).disabled = manual;
		app.deck.trackKey.disabled = manual;

	}
	if ( ! K ) return;
	syncDispatch( K );
	app.station?.sync();
	if ( cockpit ) {

		$( 'cockpit' ).dataset.light = Object.keys( TIMES ).find( key => TIMES[ key ] === app.settings.timeOfDay ) || 'day';
		$( 'bComms' ).querySelector( '.v' ).textContent = app.comms.pending ? 'TX' : 'ASK';
		$( 'bComms' ).disabled = mode !== 'play' || ! K.active() || app.comms.pending || app.comms.reports.length > 0 || K.t() < app.comms.nextRequest;

	}
	const W = WEAPONS[ K.wpn ];
	if ( K.rescue ) {

		const search = K.rescue.phase === 'search';
		$( 'fireLbl' ).textContent = search ? 'SEND' : 'FIND';
		$( 'fireSub' ).textContent = 'SPACE';
		$( 'bFire' ).setAttribute( 'aria-label', search ? 'Send beacon code' : 'Find clinic van' );
		$( 'bFire' ).disabled = !! K.rescue.finished;
		$( 'bWpn' ).disabled = true;
		$( 'vWpn' ).textContent = 'SAFE';
		if ( cockpit ) {

			$( 'bComms' ).querySelector( '.v' ).textContent = search ? 'NEXT' : 'FIND';
			$( 'bComms' ).title = 'Cue clinic channel';
			$( 'bComms' ).disabled = !! K.rescue.finished;
			app.hud.soft = [ '', '', app.mode === 'IR' ? ( app.pol ? 'BHOT' : 'WHOT' ) : '', '' ];

		}
		return;

	}
	$( 'vWpn' ).textContent = `${ W.short } ${ K.ammo[ K.wpn ] }`;
	const conf = K.confirmUntil > app.sensor.t;
	const f = $( 'bFire' );
	f.classList.toggle( 'hot', conf );
	$( 'fireLbl' ).textContent = conf ? 'CONFIRM' : 'FIRE';
	$( 'fireSub' ).textContent = `${ W.name } · ${ K.ammo[ K.wpn ] }`;
	f.setAttribute( 'aria-disabled', K.ammoLeft() === 0 || K.mode !== 'play' ? 'true' : 'false' );
	// the TEDAC's soft keys (their labels on the screen, over the four keys under it)
	if ( cockpit ) app.hud.soft = [ W.guide === 'gun' ? 'GUN' : 'MSL', W.guide === 'gun' ? `BRST ${ K.burst }` : '', app.mode === 'IR' ? ( app.pol ? 'BHOT' : 'WHOT' ) : '', 'RUN IN' ];

}

function resize() {

	layout();
	const r = viewEl.getBoundingClientRect();
	app.hud.resize( r.width, r.height, Math.min( window.devicePixelRatio || 1, 3 ) );
	app.hud.fireTop = Math.min( r.height, $( 'bFire' ).getBoundingClientRect().top - r.top );

}

function pause( on ) {

	if ( mode === 'debrief' || mode === 'brief' ) return;
	mode = on ? 'pause' : ( app.strike.mode === 'free' ? 'free' : 'play' );
	app.active = ! on;
	app.paused = on;
	app.recording?.pause( on );
	audio.setActive( ! on );
	$( 'pause' ).hidden = ! on;
	if ( on ) $( 'bResume' ).focus();

}

function showDebrief() {

	const K = app.strike;
	K.mode = 'debrief';
	app.recording?.stop();
	mode = 'debrief';
	audio.setActive( false );
	const d = K.debrief();
	$( 'dbEye' ).textContent = d.eyebrow;
	$( 'dbTitle' ).textContent = d.title;
	const tb = $( 'dbBody' );
	tb.textContent = '';
	for ( const [ k, v, bad ] of d.rows ) {

		const tr = document.createElement( 'tr' );
		if ( bad ) tr.className = 'bad';
		const a = document.createElement( 'td' );
		a.textContent = k;
		const b = document.createElement( 'td' );
		b.textContent = v;
		tr.append( a, b );
		tb.append( tr );

	}

	$( 'dbScore' ).textContent = Math.round( d.score ).toLocaleString( 'en-US' );
	$( 'debrief' ).hidden = false;
	syncUI();

}

function fire() {

	if ( mode !== 'play' ) return;
	app.strike.tryFire();
	syncUI();

}

// a weapon of the loadout by its index, or the next one
// the gun's burst limit: the next one
function cycleBurst() {

	if ( app.strike.rescue ) return;
	const K = app.strike, B = app.platform.bursts;
	if ( ! B ) return;
	K.burst = B[ ( B.indexOf( K.burst ) + 1 ) % B.length ];
	syncUI();

}

// the pilot turns in for a firing run
function runIn() {

	if ( mode === 'play' && ! app.strike.rescue ) app.strike.requestTurn();

}

function switchWeapon( i ) {

	if ( app.strike.rescue ) return;
	const K = app.strike, L = K.loadout;
	if ( i === undefined ) K.wpn = L[ ( L.indexOf( K.wpn ) + 1 ) % L.length ];
	else if ( L[ i ] ) K.wpn = L[ i ];
	K.confirmUntil = 0;
	syncUI();

}

function track() {

	app.sensor.trackToggle( app.lockables() );
	syncUI();

}

// a click: lock onto a vehicle near the cursor, else slew to the ground point
function tapAt( px, py ) {

	const S = app.sensor;
	let best = null, bd = 26;
	for ( const v of app.lockables() ) {

		const q = app.hud.proj( v.position.x, v.position.y + 1, v.position.z );
		if ( ! q.on ) continue;
		const d = Math.hypot( q.x - px, q.y - py );
		if ( d < bd ) {

			bd = d;
			best = v;

		}

	}

	if ( best ) {

		S.lock( best );

	} else {

		const g = app.groundAt( px, py );
		if ( g ) {

			S.breakTrack();
			S.cue = null;
			S.spiCmd.set( g.x, 0, g.z );

		}

	}

	syncUI();

}

app.onSortieEnd = () => showDebrief();

// A played world must be rebuilt even if the same sortie is selected again.
let returning = false;
const needsLoad = () => returning || staged.theatre !== app.mission.theatre || staged.aircraft !== app.mission.aircraft || staged.scenario !== app.mission.scenario;

function backToMenu() {

	mode = 'brief';
	app.active = false;
	app.paused = true;
	app.engine.stop();
	clearInterval( uiTimer );
	app.keys.clear();
	app.recording?.stop();
	audio.setActive( false );
	if ( focused ) toggleFocus();
	$( 'pause' ).hidden = $( 'debrief' ).hidden = true;
	returning = true;
	renderMission();
	$( 'brief' ).hidden = false;
	$( 'brief' ).showModal();
	$( 'selScenario' ).querySelector( '[aria-pressed="true"]' ).focus( { preventScroll: true } );
	$( 'brief' ).scrollTop = 0;
	syncUI();

}

// the tasking list in the brief, from the selected sortie
function renderTasks() {

	const ol = $( 'tasks' );
	ol.textContent = '';
	if ( ! ready || needsLoad() ) {

		const li = document.createElement( 'li' );
		li.className = 'pendingTasks';
		li.textContent = needsLoad() ? 'Load the mission to see its tasking.' : 'Preparing mission tasks…';
		ol.append( li );
		return;

	}

	for ( const o of app.strike.objs ) {

		const li = document.createElement( 'li' );
		li.innerHTML = '<span class="dia"><span></span></span><span></span><em></em>';
		li.children[ 0 ].firstChild.textContent = o.id;
		li.children[ 1 ].textContent = o.task.replace( /^TGT [A-Z], /, '' ).replace( /\. (MARKPOINT|CLEARED|GBU|WAIT|EXPECT|HVT|MAINTAIN|DANGER|NO PID|STOP).*$/, '' ).toLowerCase().replace( /^./, ( c ) => c.toUpperCase() );
		li.children[ 2 ].textContent = o.wpn + ( o.refs.length > 1 ? ' ×' + o.refs.length : '' );
		ol.append( li );

	}

	for ( const b of $( 'sortie' ).children ) b.setAttribute( 'aria-pressed', b.dataset.sortie === app.strike.sortie ? 'true' : 'false' );

}

// ---- the mission selectors: the loaded mission is in the URL; a change is staged and loaded with the
// button (the city, the aircraft and the targets are built once, at load)
const staged = { ...app.mission };
const available = { [ app.mission.theatre ]: true };
const title = ( s ) => s.toLowerCase().replace( /\b\w/g, ( c ) => c.toUpperCase() );
let ready = false;

function showTime() {

	const minutes = Math.round( TIMES[ chosenTime ] * 60 );
	$( 'localTime' ).textContent = String( Math.floor( minutes / 60 ) ).padStart( 2, '0' ) + ':' + String( minutes % 60 ).padStart( 2, '0' );
	for ( const g of [ 'times', 'times2' ] ) {

		for ( const b of $( g ).children ) b.setAttribute( 'aria-pressed', String( b.dataset.time === chosenTime ) );

	}

}

function renderMission() {

	const P = PLATFORMS[ staged.aircraft ], T = THEATRES[ staged.theatre ], S = SCENARIOS[ staged.scenario ];
	$( 'missionTitle' ).textContent = S.name;
	$( 'selectedFlight' ).textContent = P.short + '  ·  ' + T.name;
	$( 'cityName' ).textContent = T.name;
	previewCity( $( 'mapPreview' ), T );
	$( 'bEye' ).textContent = `${ P.short } \u00a0·\u00a0 ${ P.pod } \u00a0·\u00a0 ${ T.name }`;
	$( 'bTitle' ).textContent = S.name + ' · ' + P.callsign;
	$( 'bLede' ).textContent = S.lede;
	const extra = assignments[ staged.scenario ];
	const rescue = staged.scenario === 'rescue';
	$( 'actionKey' ).textContent = rescue ? 'SEND · Space' : 'FIRE · Space';
	$( 'actionHelp' ).textContent = rescue ? 'Send the code or regain contact during the escort' : 'Release weapon';
	$( 'cueHelp' ).textContent = rescue ? 'Cycle vans or return to the clinic van' : 'Return to the active markpoint';
	const ground = P === PLATFORMS.mq9;
	$( 'clickHelp' ).textContent = ground || rescue ? 'Lock on and track it, even while it drives' : 'Track the vehicle. In gun mode, move to the clicked spot only.';
	$( 'trackHelp' ).textContent = ground || rescue ? 'Lock onto the vehicle under the crosshair' : 'Toggle tracking. Selecting the gun releases the lock and switches to manual control.';
	$( 'radioKey' ).textContent = ground ? 'Z' : 'V · Z';
	$( 'radioHelp' ).textContent = ground ? 'Toggle full video on larger screens' : ( rescue ? 'Apache beacon' : 'Apache radio request' ) + ' · enlarge or restore the center display';
	for ( const key of document.querySelectorAll( '.apacheKeys' ) ) key.hidden = ground;
	for ( const key of document.querySelectorAll( '.apacheStores' ) ) key.hidden = ground || rescue;
	for ( const key of document.querySelectorAll( '.storesKey' ) ) key.hidden = rescue;
	$( 'bBonus' ).hidden = ! extra;
	$( 'bBonus' ).textContent = extra ? '+500 · ' + extra.join( '  /  ' ) : '';
	$( 'bLoad' ).hidden = rescue;
	$( 'bAcft' ).textContent = rescue ? P.short + ' · Clinic relay online. Weapons safed for this sortie.' : P.desc;
	$( 'bRoe' ).innerHTML = rescue ? '<b>RELAY</b>' : '<b>ROE</b>';
	$( 'bRoe' ).append( S.roe );
	$( 'bLoad' ).textContent = 'LOADOUT ';
	for ( const [ id, n ] of P.loadout ) {

		const sp = document.createElement( 'span' );
		sp.textContent = `${ n }× ${ WEAPONS[ id ].name } ${ title( WEAPONS[ id ].label ) }`;
		$( 'bLoad' ).append( sp );

	}

	for ( const [ g, key ] of [ [ 'selTheatre', 'theatre' ], [ 'selAircraft', 'aircraft' ], [ 'selScenario', 'scenario' ] ] ) {

		for ( const b of $( g ).children ) b.setAttribute( 'aria-pressed', b.dataset.id === staged[ key ] ? 'true' : 'false' );

	}

	for ( const b of $( 'selTheatre' ).children ) {

		const ok = available[ b.dataset.id ] !== false;
		b.setAttribute( 'aria-disabled', ok ? 'false' : 'true' );
		b.title = ok ? '' : 'Map unavailable';

	}

	$( 'bStart' ).textContent = needsLoad() ? 'Load mission' : 'Begin sortie';
	$( 'bStart' ).disabled = available[ staged.theatre ] === false || ( ! needsLoad() && ! ready );
	$( 'brief' ).classList.toggle( 'pendingLoad', needsLoad() );
	$( 'sortie' ).hidden = needsLoad() || ! app.people || ! PEOPLE_TASKING || staged.scenario !== 'overwatch';
	renderTasks();

}

function fillSelector( id, table, key, label ) {

	const g = $( id );
	for ( const k of Object.keys( table ) ) {

		const b = document.createElement( 'button' );
		b.type = 'button';
		b.dataset.id = k;
		b.textContent = label( table[ k ] );
		g.append( b );

	}

	g.addEventListener( 'click', ( e ) => {

		const b = e.target.closest( '[data-id]' );
		if ( ! b || b.getAttribute( 'aria-disabled' ) === 'true' ) return;
		staged[ key ] = b.dataset.id;
		renderMission();

	} );

}

fillSelector( 'selTheatre', THEATRES, 'theatre', ( t ) => t.name );
$( 'cityCount' ).textContent = String( Object.keys( THEATRES ).length ).padStart( 2, '0' );
fillSelector( 'selAircraft', PLATFORMS, 'aircraft', ( p ) => p.short );
fillSelector( 'selScenario', SCENARIOS, 'scenario', ( s ) => s.name );
decorateChoices( $( 'brief' ), PLATFORMS );
$( 'brief' ).addEventListener( 'cancel', ( e ) => e.preventDefault() );
$( 'openBriefing' ).onclick = () => $( 'missionInfo' ).showModal();
$( 'openControls' ).onclick = () => $( 'controlInfo' ).showModal();
showTime();
$( 'pTitle' ).textContent = `${ app.platform.callsign } on station`;
renderMission();
$( 'brief' ).showModal();

// which theatres have their map downloaded
for ( const [ id, T ] of Object.entries( THEATRES ) ) {

	if ( available[ id ] ) continue;
	const url = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'maps/' + T.map + '.json';
	fetch( url, { method: 'HEAD' } ).then( ( r ) => {

		// Vite's dev server answers a missing file with the page itself
		available[ id ] = r.ok && ! ( r.headers.get( 'content-type' ) || '' ).includes( 'text/html' );

	} ).catch( () => {

		available[ id ] = false;

	} ).then( renderMission );

}

$( 'sortie' ).addEventListener( 'click', ( e ) => {

	const b = e.target.closest( '[data-sortie]' );
	if ( b && app.strike && app.strike.selectSortie( b.dataset.sortie ) ) renderTasks();

} );

app.init( ( p, text ) => {

	$( 'loadFill' ).style.width = ( p * 100 ).toFixed( 1 ) + '%';
	$( 'loadPct' ).textContent = Math.round( p * 100 ) + '%';
	if ( text ) $( 'loadText' ).textContent = text;

} ).then( () => {

	$( 'loadFill' ).style.width = '100%';
	$( 'loadPct' ).textContent = '100%';
	$( 'loadText' ).textContent = 'Ready';
	ready = true;
	if ( app.settings.timeOfDay !== TIMES[ chosenTime ] ) app.setTime( TIMES[ chosenTime ] );
	if ( app.mapFallback ) {

		// Reflect the map that actually loaded.
		available[ initialCity ] = false;
		available[ app.mission.theatre ] = true;
		if ( staged.theatre === initialCity ) staged.theatre = app.mission.theatre;

	}

	renderMission();
	resize();
	syncUI();

} ).catch( ( e ) => {

	console.error( e );
	$( 'err' ).textContent = 'Something went wrong: ' + e.message;
	$( 'err' ).hidden = false;

} );

window.addEventListener( 'resize', () => app.hud && resize() );

$( 'bStart' ).addEventListener( 'click', () => {

	if ( needsLoad() ) {

		saveMission( staged );
		const search = '?' + new URLSearchParams( { ...staged, time: chosenTime, weather: app.weather.mode, replay: Number( $( 'autoReplay' ).checked ) } ).toString();
		if ( location.search === search ) location.reload();
		else location.search = search;
		return;

	}

	saveMission( app.mission );
	$( 'brief' ).close();
	$( 'brief' ).hidden = true;
	mode = 'play';
	app.active = true;
	audio.start();
	app.strike.start();
	if ( $( 'autoReplay' ).checked ) app.recording.start( true );
	syncUI();
	app.start();
	uiTimer = setInterval( syncUI, 250 );

} );

for ( const g of [ 'times', 'times2' ] ) $( g ).addEventListener( 'click', ( e ) => {

	const b = e.target.closest( '[data-time]' );
	if ( b ) {

		chosenTime = b.dataset.time;
		showTime();
		if ( ready ) {

			app.setTime( TIMES[ chosenTime ] );
			syncUI();

		}

	}

} );

$( 'bResume' ).addEventListener( 'click', () => pause( false ) );
$( 'bBackMenu' ).addEventListener( 'click', backToMenu );
$( 'bDebriefMenu' ).addEventListener( 'click', backToMenu );
$( 'bQuit' ).addEventListener( 'click', () => window.close() );
$( 'bMenu' ).addEventListener( 'click', () => {

	if ( mode === 'play' ) pause( true );
	else if ( mode === 'free' ) showDebrief();

} );

$( 'bAgain' ).addEventListener( 'click', () => location.reload() );
$( 'bWatch' ).addEventListener( 'click', () => {

	$( 'debrief' ).hidden = true;
	app.strike.mode = 'free';
	mode = 'free';
	app.active = true;
	audio.setActive( true );
	syncUI();

} );

$( 'bFire' ).addEventListener( 'click', fire );
$( 'bWpn' ).addEventListener( 'click', () => switchWeapon() );
$( 'bCue' ).addEventListener( 'click', () => app.strike.cue() );
$( 'bMode' ).addEventListener( 'click', () => {

	app.setMode( app.mode === 'IR' ? 'EO' : 'IR' );
	syncUI();

} );

$( 'bIn' ).addEventListener( 'click', () => app.sensor.zoomStep( 1 ) );
$( 'bOut' ).addEventListener( 'click', () => app.sensor.zoomStep( - 1 ) );
$( 'bTrk' ).addEventListener( 'click', track );
$( 'bPol' ).addEventListener( 'click', () => {

	app.pol ^= 1;
	syncUI();

} );

function cycleColor() {

	const order = [ 'white', 'green', 'cyan' ];
	app.hud.symbology = order[ ( order.indexOf( app.hud.symbology ) + 1 ) % order.length ];
	try {

		localStorage.setItem( 'mq9.symbology', app.hud.symbology );

	} catch { /* storage unavailable */ }
	app.station?.sync();

}

// ---- keyboard
window.addEventListener( 'keydown', ( e ) => {

	if ( $( 'replay' ).open || e.target === $( 'railGrip' ) && e.code.startsWith( 'Arrow' ) ) return;
	if ( ! cockpit && mode === 'play' && ! e.repeat && /^(Key[WASDMPHZ]|Arrow(Up|Down|Left|Right)|Digit[1-3])$/.test( e.code ) ) audio.play( 'switch', 0.027, 0, 1.4 + Math.random() * 0.1 );
	if ( e.target?.tagName === 'BUTTON' && ( e.code === 'Space' || e.code === 'Enter' ) &&
		! ( e.code === 'Space' && mode === 'play' && app.strike.rescue ) ) return;
	if ( e.target?.type === 'range' && e.code.startsWith( 'Arrow' ) ) return;
	if ( mode === 'brief' || mode === 'debrief' ) return;
	app.keys.add( e.code );
	if ( mode === 'pause' && e.code !== 'Escape' ) return;
	if ( cockpit && e.code === 'KeyI' ) document.body.classList.add( 'showKeys' );
	const P = app.sensorPost.params;
	switch ( e.code ) {

		case 'Space': e.preventDefault(); if ( ! app.strike.rescue || ! e.repeat ) fire(); break;
		case 'KeyJ': if ( ! e.repeat ) dispatchAction(); break;
		case 'Tab': e.preventDefault(); switchWeapon(); break;
		case 'Digit1': switchWeapon( 0 ); break;
		case 'Digit2': switchWeapon( 1 ); break;
		case 'Digit3': switchWeapon( 2 ); break;
		case 'KeyR': runIn(); break;
		case 'KeyV': if ( ! e.repeat ) requestClearance(); break;
		case 'KeyZ': if ( ! e.repeat ) toggleFocus(); break;
		case 'KeyB': cycleBurst(); break;
		case 'KeyC': app.strike.cue(); break;
		case 'KeyT': track(); break;
		case 'KeyQ': if ( ! e.repeat ) app.sensor.zoomStep( - 1 ); break;
		case 'KeyE': if ( ! e.repeat ) app.sensor.zoomStep( 1 ); break;
		case 'KeyM': app.setMode( app.mode === 'IR' ? 'EO' : 'IR' ); break;
		case 'KeyP': app.pol ^= 1; break;
		case 'BracketLeft': P.level.value = Math.max( - 0.5, P.level.value - 0.05 ); break;
		case 'BracketRight': P.level.value = Math.min( 0.5, P.level.value + 0.05 ); break;
		case 'Minus': P.gain.value = Math.max( 0.4, P.gain.value / 1.15 ); break;
		case 'Equal': P.gain.value = Math.min( 4, P.gain.value * 1.15 ); break;
		case 'KeyG': P.level.value = 0; P.gain.value = 1; break;
		case 'KeyH': cycleColor(); break;
		case 'Escape': pause( mode !== 'pause' ); break;
		default: return;

	}

	syncUI();

} );

window.addEventListener( 'keyup', ( e ) => app.keys.delete( e.code ) );
window.addEventListener( 'blur', () => app.keys.clear() );

// ---- mouse: drag slews (the ground under the cursor stays under it), click locks or slews
const ptrs = new Map();
viewEl.addEventListener( 'pointerdown', ( e ) => {

	if ( e.target.closest( 'button, .ov' ) ) return;
	ptrs.set( e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now(), drag: false } );

} );

window.addEventListener( 'pointermove', ( e ) => {

	const p = ptrs.get( e.pointerId );
	if ( ! p || ( mode !== 'play' && mode !== 'free' ) ) return;
	if ( ! p.drag && Math.hypot( e.clientX - p.sx, e.clientY - p.sy ) > 7 ) p.drag = true;
	if ( p.drag ) {

		const r = viewEl.getBoundingClientRect();
		const g0 = app.groundAt( p.x - r.left, p.y - r.top ), g1 = app.groundAt( e.clientX - r.left, e.clientY - r.top );
		if ( g0 && g1 ) {

			const S = app.sensor;
			// with a lock the aim point moves on the target, finer than the drag
			const k = S.track ? 0.35 : 1;
			S.slewWorld( - ( g1.x - g0.x ) * k, - ( g1.z - g0.z ) * k );

		}

	}

	p.x = e.clientX;
	p.y = e.clientY;

} );

window.addEventListener( 'pointerup', ( e ) => {

	const p = ptrs.get( e.pointerId );
	ptrs.delete( e.pointerId );
	if ( ! p || p.drag || ( mode !== 'play' && mode !== 'free' ) || performance.now() - p.t0 > 450 ) return;
	const r = viewEl.getBoundingClientRect();
	tapAt( p.x - r.left, p.y - r.top );

} );

const zoomWheel = new ZoomWheel();
viewEl.addEventListener( 'wheel', ( e ) => {

	e.preventDefault();
	if ( mode === 'play' || mode === 'free' ) app.sensor.zoomStep( zoomWheel.step( e ) );

}, { passive: false } );

document.addEventListener( 'visibilitychange', () => {

	if ( document.hidden && mode === 'play' ) pause( true );

} );

// ---- the TEDAC's controls (Tedac.js)
const display = { brt: 1, con: 1 };
function setDisplay() {

	$( 'view' ).querySelector( 'canvas:not(#hud)' ).style.filter = `brightness(${ display.brt }) contrast(${ display.con })`;

}

if ( cockpit ) $( 'tedacKeys' ).addEventListener( 'click', ( e ) => {

	const b = e.target.closest( '[data-key]' );
	if ( ! b || ( mode !== 'play' && mode !== 'free' && mode !== 'pause' ) ) return;
	const S = app.sensor, P = app.sensorPost.params, H = app.hud;
	const step = ( r, f ) => S.slewGround( r * S.viewWidth() * 0.06, f * S.viewWidth() * 0.06 );
	const act = {
		tad: () => app.setMode( app.mode === 'IR' ? 'EO' : 'IR' ),
		daynt: () => { H.night = ! H.night; },
		'lev+': () => { P.level.value = Math.min( 0.5, P.level.value + 0.05 ); },
		'lev-': () => { P.level.value = Math.max( - 0.5, P.level.value - 0.05 ); },
		'gain+': () => { P.gain.value = Math.min( 4, P.gain.value * 1.15 ); },
		'gain-': () => { P.gain.value = Math.max( 0.4, P.gain.value / 1.15 ); },
		'rf+': () => S.zoomStep( 1 ),
		'rf-': () => S.zoomStep( - 1 ),
		'el+': () => step( 0, 1 ),
		'el-': () => step( 0, - 1 ),
		'az-': () => step( - 1, 0 ),
		'az+': () => step( 1, 0 ),
		'sym+': () => { H.sym = Math.min( 1, H.sym + 0.15 ); },
		'sym-': () => { H.sym = Math.max( 0.25, H.sym - 0.15 ); },
		'brt+': () => { display.brt = Math.min( 1.4, display.brt + 0.1 ); setDisplay(); },
		'brt-': () => { display.brt = Math.max( 0.4, display.brt - 0.1 ); setDisplay(); },
		'con+': () => { display.con = Math.min( 1.6, display.con + 0.1 ); setDisplay(); },
		'con-': () => { display.con = Math.max( 0.6, display.con - 0.1 ); setDisplay(); },
		star: () => track(),
		b1: () => switchWeapon(),
		b2: () => cycleBurst(),
		b3: () => { if ( app.mode === 'IR' ) app.pol ^= 1; },
		b4: () => runIn(),
	}[ b.dataset.key ];
	if ( act ) {

		act();
		syncUI();

	}

} );
