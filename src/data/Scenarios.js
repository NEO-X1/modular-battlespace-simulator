import { DEFAULT_THEATRE, THEATRES } from './Theatres.js';
import { PLATFORMS } from './Platforms.js';

// The kinds of sortie (built by Strike.js: build_<id>). Every one plays among the city's civilian traffic;
// the brief shows `lede` and `roe`.
const catalog = {

	overwatch: {
		name: 'OVERWATCH',
		lede: 'Overwatch above the city. Find each markpoint on the feed, confirm it, and keep the crosshair on it until the weapon hits.',
		roe: 'Civilians on foot and in traffic share the streets and have no markpoint. Technicals carry a heavy machine gun in the bed; civilian pickups don\'t. A CDE warning shows when civilians are inside the weapon\'s radius.',
	},

	rescue: {
		name: 'LOST SIGNAL',
		lede: 'A clinic van has lost its radio in a citywide outage. Three vans are transmitting on the backup channel. Find the crew before their battery dies.',
		roe: 'Use CUE to cycle vans. Match all four short and long pulses, then press SEND or Space. Keep the van in view for 16 seconds and follow relay instructions. A wrong call costs 8 seconds.',
	},

	missile: {
		name: 'MISSILE PLATFORM',
		lede: 'A missile platform is parked in a yard at markpoint A. Look for four raised tubes on a heavy truck.',
		roe: 'Civilian traffic is active nearby. Destroying the platform triggers a large secondary explosion and a brief bright flash across the thermal display.',
	},

	convoy: {
		name: 'CONVOY',
		lede: 'A convoy is staging to leave the city: two technicals escorting two trucks of ammunition. Stop it before it reaches the edge of the area. Stopping the lead blocks the road.',
		roe: 'Cleared hot on the convoy once it moves. Civilian traffic shares the road with it. A convoy vehicle that leaves the area has escaped.',
	},

	hvt: {
		name: 'HIGH-VALUE TARGET',
		lede: 'A white sedan carrying a high-value individual will leave a compound with an escort pickup. Keep positive identification through the traffic: other white sedans are on the road. Strike only where it stops.',
		roe: 'Hold fire while the target moves. When it stops, the JTAC clears you hot. If you lose the track the controller can only give an approximate last-known position.',
	},

	tic: {
		name: 'TROOPS IN CONTACT',
		lede: 'Friendly troops (markpoint FF) are pinned down by fire from two technicals and a building. Find the shooters by their tracers and muzzle flashes; the JTAC talks you on and marks them when he can.',
		roe: 'Danger close is approved by the ground commander: release near friendlies needs a confirm. Fratricide ends the sortie.',
	},

	scoot: {
		name: 'SHOOT AND SCOOT',
		lede: 'A rocket team is hiding in the city. When it fires, find the launch point by the smoke and the hot launcher, then follow the pickup when it runs. Strike when it stops.',
		roe: 'No clearance before the launch (no PID). Other pickups drive the same streets. Strike the launcher where it stops, away from civilians.',
	},

	vbied: {
		name: 'CAR BOMB',
		lede: 'A white box truck packed with explosives will drive at a friendly checkpoint (markpoint FF) through the city traffic. Stop it on the way. Other white trucks are on the road.',
		roe: 'Cleared hot once it moves. Its charge goes up when you hit it, far bigger than your weapon: choose where. If it reaches the checkpoint, it detonates there.',
	},

	meet: {
		name: 'ARMS HANDOVER',
		lede: 'A truck of weapons and the buyers\' pickup are driving to a meeting from two sides of the city. Watch them meet, then strike: parked together, one well-placed strike can take both. After the handover they split up.',
		roe: 'Hold fire until they meet: the handover is the identification. A civilian van is parked on the same street.',
	},

};

// The menu, saved selections and links all use this same lineup. Retired
// missions remain in the source so they can be reworked later.
const lineup = [ 'convoy', 'tic', 'scoot', 'missile', 'vbied', 'overwatch' ];
export const SCENARIOS = Object.fromEntries( lineup.map( id => [ id, catalog[ id ] ] ) );
export const DEFAULT_SCENARIO = lineup[ 0 ];

export function playableScenario( id ) {

	return Object.hasOwn( SCENARIOS, id ) ? id : DEFAULT_SCENARIO;

}

// the selected mission: URL (?theatre= & aircraft= & scenario=), else the last one played, else the defaults
export function readMission( qs = new URLSearchParams( location.search ) ) {

	let saved = {};
	try {

		saved = JSON.parse( localStorage.getItem( 'mq9.mission' ) || '{}' ) || {};

	} catch { /* storage unavailable */ }

	const pick = ( key, table, def ) => {

		const v = qs.get( key ) || saved[ key ];
		if ( key === 'theatre' && v === 'tunis' ) return 'sanaa';
		return Object.hasOwn( table, v ) ? v : def;

	};

	return {
		theatre: pick( 'theatre', THEATRES, DEFAULT_THEATRE ),
		aircraft: pick( 'aircraft', PLATFORMS, 'mq9' ),
		scenario: playableScenario( qs.get( 'scenario' ) || saved.scenario ),
	};

}

export function saveMission( m ) {

	try {

		localStorage.setItem( 'mq9.mission', JSON.stringify( m ) );

	} catch { /* storage unavailable */ }

}
