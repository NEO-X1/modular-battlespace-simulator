import { Color, Group, Mesh, Vector3 } from '../engine/index.js';
import { Builder } from '../city/GeoBuilder.js';
import { LAYER } from '../city/CityMaterial.js';
import { BuildingBuilder, makeBuildingSpec } from '../city/Building.js';
import { rubbleHeap } from '../city/Props.js';
import { useStaticVelocity } from '../post/CameraVelocity.js';
import { OsmCity } from '../city/OsmCity.js';
import { WEAPONS, isLaser } from '../data/Weapons.js';
import { MQ9 } from '../data/Platforms.js';
import { playableScenario } from '../data/Scenarios.js';
import { DEBRIS } from '../fx/Blast.js';
import { Assignment, LostSignal } from './Dispatch.js';

// The sortie (ported from reaper-ir-strike.html, then made data-driven): the aircraft's loadout
// (Platforms.js, Weapons.js), the scenario's targets among the city's civilian traffic (build_<scenario>),
// the weapons and their flight, collateral damage estimates, danger close, clearance, the damage model,
// explosions, radio, score.
//
// Scenarios (Scenarios.js):
//   overwatch  A a technical in a walled courtyard, B two technicals driving, C a weapons cache, D a fuel bowser
//   convoy     two technicals and two ammunition trucks leaving the city along a real route out
//   hvt        a white sedan with an escort through traffic with look-alikes; cleared only where it stops
//   tic        friendlies (FF) under fire from two technicals and a building (tracers, muzzle flashes, RPGs)
//   scoot      a rocket team: the launch, the point of origin, the launcher running and stopping
//   vbied      a car bomb driving at a friendly checkpoint through traffic; hit, its charge goes up
//   meet       an arms handover: a truck and a pickup drive to a meeting, stop, then split up
//
// Weapons fly to the laser spot (= the sensor point of interest) or to the coordinates at release (GPS).
// A CEP scatter per shot. Release with civilians inside the weapon's radius, or friendlies inside its danger
// close range, needs a confirm (fire again within 2.6 s); a target not cleared hot can't be engaged.

const fr = ( a, b ) => a + ( b - a ) * Math.random();
const fg = () => {

	let u = 0;
	while ( ! u ) u = Math.random();
	return Math.sqrt( - 2 * Math.log( u ) ) * Math.cos( 6.283 * Math.random() );

};

// people tasking (E: fighters at a technical, F: fighters on a roof): cancelled by the user (2026-11-09), kept
// switchable. Civilians on foot stay either way.
export const PEOPLE_TASKING = false;
const D2R = Math.PI / 180;
const MAGS = { HF: 1, GBU: 2.4, SEC: 0.55, AMMO: 0.7, FUEL: 1.4, VEH: 0.6 };
const WHITE = [ 0.86, 0.86, 0.84 ];
const COMPASS = [ 'NORTH', 'NORTH-EAST', 'EAST', 'SOUTH-EAST', 'SOUTH', 'SOUTH-WEST', 'WEST', 'NORTH-WEST' ];
// x east, z south
const compass = ( dx, dz ) => COMPASS[ Math.round( ( ( Math.atan2( dx, - dz ) / D2R + 360 ) % 360 ) / 45 ) % 8 ];
const angDiff = ( a, b ) => Math.abs( ( ( a - b ) % 6.283 + 9.425 ) % 6.283 - 3.1416 );

export class Strike {

	constructor( app ) {

		this.app = app;
		this.rand = app.rand;
		this.traffic = app.traffic;
		this.blast = app.blast;
		this.fx = app.fx;
		this.city = app.city;
		this.sensor = app.sensor;
		this.platform = app.platform || MQ9;
		this.heli = this.platform.flight === 'helo';
		this.scenario = playableScenario( app.scenarioId );
		this.callsign = this.platform.callsign.split( ' ' )[ 0 ];
		this.loadout = this.platform.loadout.map( ( [ id ] ) => id );
		this.ammo = Object.fromEntries( this.platform.loadout );
		this.ammo0 = { ...this.ammo };
		this.wpn = this.loadout[ 0 ];
		// the gun's burst limit; the gun busy firing until coolUntil
		this.burst = this.platform.bursts ? this.platform.bursts[ 1 ] : 20;
		this.coolUntil = 0;
		this.phaseSeen = 'orbit';
		this.inConstraints = false;
		this.timers = [];
		this.msgQ = [];
		this.inflight = [];
		this.confirmUntil = 0;
		this.dcAck = null;
		this.holdSaid = - 99;
		this.st = { shots: 0, rounds: 0, hostile: 0, civV: 0, civB: 0, civP: 0, fighters: 0, frat: 0 };
		this.mode = 'brief'; // brief | play | free | debrief
		this.endAt = 0;
		this.startT = 0;
		this.activeT = 0;
		this.lasing = false;
		this.kick = 0;
		this.kickT = 0;
		this.imp = null;
		this.platformFlashT = - Infinity;
		this.crater = 0;
		this.flashes = [];
		this.civHit = new Set();
		this.burners = [];
		this.movers = [];
		this.vfires = []; // burning wrecks (vehicleFire)
		this.collapses = []; // target buildings coming down
		this.gunners = [];
		this.onStart = [];
		this.bldgs = []; // target buildings (the cache, a firing point): hp, destroyed on their own
		this.spots = []; // where the scenario's sites are ({ x, z, r }: civilians and other sites keep off)
		this.sites = null; // overwatch's lots (Dressing.js dresses them)
		this.cache = null;
		this.ff = null; // friendlies: { x, z, vehicles }
		this.convoy = [];
		// a burning fragment that lands keeps burning where it fell
		this.blast.onLand = ( x, z ) => this.burn( x, this.blast.groundAt( x, z ) + 0.15, z, fr( 0.25, 0.45 ), fr( 12, 35 ) );

		this.buildSites();

	}

	// Selection also changes automatically when a store is empty.
	get wpn() { return this._wpn; }

	set wpn( id ) {

		this._wpn = id;
		if ( this.heli ) this.sensor.setManualOnly( id === 'M230' );

	}

	t() {

		return this.sensor.t;

	}

	say( who, text ) {

		this.app.hud.say( who, text, this.t() );

	}

	// the aircrew on the radio
	me( text ) {

		this.say( this.callsign, text );

	}

	ammoLeft() {

		return this.loadout.reduce( ( n, id ) => n + this.ammo[ id ], 0 );

	}

	// the loadout's weapon for a kind of target, for the brief: buildings get the biggest, vehicles the
	// smallest, movers a laser-guided one (a GPS bomb goes where the target was)
	rec( kind ) {

		const W = this.loadout.map( ( id ) => WEAPONS[ id ] );
		if ( kind === 'bldg' ) return W.reduce( ( a, b ) => b.mag > a.mag ? b : a ).name;
		const ok = W.filter( ( w ) => kind !== 'mover' || isLaser( w ) );
		return ( ok.length ? ok.reduce( ( a, b ) => b.mag < a.mag ? b : a ) : W[ 0 ] ).name;

	}

	// ---------------------------------------------------------------- sites

	addMeshes( B, group, { cast = true } = {} ) {

		const M = this.app.materials;
		for ( const [ key, mat ] of [ [ 'city', M.city ], [ 'window', M.window ] ] ) {

			const b = B.batches[ key ];
			if ( ! b || ! b.vcount ) continue;
			const m = new Mesh( b.build(), mat );
			m.castShadow = cast && key === 'city';
			m.receiveShadow = true;
			group.add( m );

		}

	}

	// an empty walled plot (the city builds their walls) at a distance from the centre and the other sites
	pickLot( rMin, rMax, avoid, minW = 13, minD = 14 ) {

		const ok = ( l, a, b ) => {

			const r = Math.hypot( l.x, l.z );
			return r > a && r < b && l.w >= minW && l.d >= minD && avoid.every( ( u ) => Math.hypot( u.x - l.x, u.z - l.z ) > 220 );

		};

		let lots = this.city.emptyLots.filter( ( l ) => ok( l, rMin, rMax ) );
		if ( ! lots.length ) lots = this.city.emptyLots.filter( ( l ) => ok( l, 100, 1100 ) );
		const l = lots.length ? lots[ Math.floor( this.rand() * lots.length ) ] : this.city.emptyLots[ 0 ];
		this.city.emptyLots.splice( this.city.emptyLots.indexOf( l ), 1 );
		return l;

	}

	// an empty plot dMin..dMax from a point, 50 m clear of `avoid`
	pickLotNear( cx, cz, dMin, dMax, avoid = [], minW = 12, minD = 13 ) {

		const ok = ( l ) => {

			const d = Math.hypot( l.x - cx, l.z - cz );
			return d > dMin && d < dMax && l.w >= minW && l.d >= minD && avoid.every( ( u ) => Math.hypot( u.x - l.x, u.z - l.z ) > 50 );

		};

		let lots = this.city.emptyLots.filter( ok );
		if ( ! lots.length ) lots = this.city.emptyLots.filter( ( l ) => Math.hypot( l.x - cx, l.z - cz ) < dMax * 1.6 && l.w >= 10 && l.d >= 10 );
		if ( ! lots.length ) return null;
		const l = lots[ Math.floor( this.rand() * lots.length ) ];
		this.city.emptyLots.splice( this.city.emptyLots.indexOf( l ), 1 );
		return l;

	}

	// plot-local point (u across, v deep, -0.5 .. 0.5; v = -0.5 is the street side) -> Vector3
	lotPoint( l, u, v ) {

		return new Vector3( l.x + l.f.x * u * l.w + l.n.x * v * l.d, 0, l.z + l.f.z * u * l.w + l.n.z * v * l.d );

	}

	yawToward( from, to ) {

		return Math.atan2( - ( to.z - from.z ), to.x - from.x );

	}

	// every street edge [ a, b ] (both ways)
	edges() {

		if ( ! this._edges ) {

			this._edges = [];
			for ( const a of this.traffic.nodes.values() ) for ( const b of a.out ) this._edges.push( [ a, b ] );

		}

		return this._edges;

	}

	// a random edge at least minL long whose middle is rMin..rMax from the centre, clear of the sites
	// (and passing ok( a, b )); relaxed step by step if there is none
	pickEdge( minL, rMin, rMax, ok = null ) {

		const T = this.traffic;
		const c = this.edges().filter( ( [ a, b ] ) => {

			const mx = ( a.x + b.x ) / 2, mz = ( a.z + b.z ) / 2, r = Math.hypot( mx, mz );
			return T.edgeLen( a, b ) >= minL && r >= rMin && r <= rMax && this.spots.every( ( u ) => Math.hypot( u.x - mx, u.z - mz ) > ( u.r ?? 200 ) ) && ( ! ok || ok( a, b ) );

		} );
		if ( ! c.length ) return minL > 20 ? this.pickEdge( minL * 0.7, rMin * 0.7, rMax * 1.3, ok ) : this.edges()[ 0 ];
		return c[ Math.floor( this.rand() * c.length ) ];

	}

	halfWidth( a, b ) {

		return this.traffic.graph ? this.traffic.graph.width( a, b ) / 2 : 4;

	}

	// how far a vehicle on its edge pulls over from its lane to stop at the kerb
	kerb( v ) {

		if ( ! v.from ) return 0;
		return Math.max( 0, this.halfWidth( v.from, v.to ) - 1.1 - this.traffic.laneOf( v.from, v.to ) );

	}

	// a vehicle parked at the kerb of edge a -> b, `s` m along it, facing along it (or back: rev)
	parkOn( a, b, s, o, rev = false ) {

		const T = this.traffic;
		const p = T.lanePoint( a, b, s, this.halfWidth( a, b ) - 1.1 );
		return T.add( { x: p.x, z: p.z, yaw: Math.atan2( - ( b.z - a.z ), b.x - a.x ) + ( rev ? Math.PI : 0 ), engine: 0.3, ...o } );

	}

	// a drive along the streets from edge a -> b without coming back on itself: `outward` heads for the edge
	// of the area (and ends beyond 1190 m), else it wanders inside maxR for about `length` m and ends on an
	// edge long enough to stop on
	walk( a, b, { length = 1500, outward = false, maxR = 950 } = {} ) {

		const T = this.traffic, far = ( n ) => Math.max( Math.abs( n.x ), Math.abs( n.z ) );
		let best = null;
		for ( let tries = 0; tries < 40; tries ++ ) {

			const path = [ a, b ], seen = new Set( path );
			let L = T.edgeLen( a, b );
			for ( let k = 0; k < 140; k ++ ) {

				const at = path[ path.length - 1 ], prev = path[ path.length - 2 ];
				const opts = at.out.filter( ( n ) => ! seen.has( n ) && ( outward || Math.hypot( n.x, n.z ) < maxR ) );
				if ( ! opts.length ) break;
				let n;
				if ( outward ) {

					let bs = - Infinity;
					for ( const o of opts ) {

						const sc = far( o ) + this.rand() * 90;
						if ( sc > bs ) {

							bs = sc;
							n = o;

						}

					}

				} else {

					// mostly straight on, now and then a turn
					const dl = Math.hypot( at.x - prev.x, at.z - prev.z ) || 1;
					const straight = opts.find( ( o ) => ( ( o.x - at.x ) * ( at.x - prev.x ) + ( o.z - at.z ) * ( at.z - prev.z ) ) / ( dl * ( Math.hypot( o.x - at.x, o.z - at.z ) || 1 ) ) > 0.9 );
					n = straight && this.rand() < 0.55 ? straight : opts[ Math.floor( this.rand() * opts.length ) ];

				}

				const e = T.edgeLen( at, n );
				path.push( n );
				seen.add( n );
				L += e;
				if ( outward ? far( n ) > 1190 : L > length && e > 50 ) return path;

			}

			if ( outward && ( ! best || far( path[ path.length - 1 ] ) > far( best[ best.length - 1 ] ) ) ) best = path;

		}

		return best;

	}

	buildSites() {

		const T = this.traffic;
		const group = this.group = new Group();
		group.name = 'sites';
		this.app.scene.add( group );
		this.objs = [];
		this[ 'build_' + this.scenario ]();

		// civilian traffic and parked cars
		T.spawnTraffic( 28, [ 'sedan', 'sedan', 'pickup', 'van', 'sedan', 'truck', 'sedan', 'pickup' ] );
		T.spawnParked( 22, [ 'sedan', 'sedan', 'pickup', 'van', 'sedan' ] );
		useStaticVelocity( group );
		for ( const o of this.objs ) {

			o.done = false;
			o.wpn = o.wpn || this.rec( o.kind || 'veh' );

		}

		this.allObjs = [ ...this.objs ];
		this.sortie = 'vehicles';
		this.announced = null;

	}

	build_rescue() {

		this.rescue = new LostSignal( this );

	}

	build_missile() {

		const lot = this.pickLot( 250, 650, [], 14, 18 );
		const p = this.lotPoint( lot, 0, 0 );
		const v = this.traffic.add( {
			kind: 'platform', x: p.x, z: p.z, yaw: this.yawToward( p, this.lotPoint( lot, 0, - 0.5 ) ),
			engine: 0.35, hostile: true, obj: 'A',
		} );
		this.spots = [ { x: p.x, z: p.z } ];
		this.objs = [ {
			id: 'A', name: 'MISSILE PLATFORM', kind: 'veh', refs: [ v ],
			task: 'TGT A, MISSILE PLATFORM IN THE YARD. MARKPOINT A.',
		} ];

	}

	// ---------------------------------------------------------------- scenario: overwatch

	build_overwatch() {

		const T = this.traffic;
		const used = [];

		// A: a technical in a walled yard, facing the gate
		const lA = this.pickLot( 250, 600, used );
		used.push( lA );
		const gA = this.lotPoint( lA, 0, - 0.5 );
		const pA = this.lotPoint( lA, fr( - 0.1, 0.1 ), fr( 0, 0.15 ) );
		this.vA = T.add( { kind: 'technical', x: pA.x, z: pA.z, yaw: this.yawToward( pA, gA ) + fr( - 0.4, 0.4 ), engine: 0.55, hostile: true, obj: 'A' } );

		// C: the cache building at the back of its plot, crates in the yard
		const lC = this.pickLot( 300, 700, used, 14, 18 );
		used.push( lC );
		this.cache = this.cacheBuilding( lC );
		this.bldgs.push( this.cache );

		// D: the depot: the bowser and a truck, a civilian van in the street outside the gate
		const lD = this.pickLot( 300, 800, used, 14, 16 );
		used.push( lD );
		const gD = this.lotPoint( lD, 0, - 0.5 );
		const yawD = this.yawToward( this.lotPoint( lD, 0, 0 ), gD );
		const p1 = this.lotPoint( lD, - 0.22, 0.05 ), p2 = this.lotPoint( lD, 0.24, 0.1 );
		this.vD = T.add( { kind: 'bowser', x: p1.x, z: p1.z, yaw: yawD + fr( - 0.15, 0.15 ), engine: 0.08, hostile: true, obj: 'D' } );
		T.add( { kind: 'truck', x: p2.x, z: p2.z, yaw: yawD + Math.PI + fr( - 0.2, 0.2 ), engine: 0.06, hostile: true } );
		const out = this.lotPoint( lD, 0.3, - 0.5 ).add( new Vector3( - lD.n.x * 4, 0, - lD.n.z * 4 ) );
		this.vDciv = T.add( { kind: 'van', x: out.x, z: out.z, yaw: Math.atan2( - lD.f.z, lD.f.x ), engine: 0.1 } );

		this.sites = { A: lA, C: lC, D: lD };
		this.spots = used.map( ( l ) => ( { x: l.x, z: l.z } ) );

		// B: two technicals driving the streets of a district away from the other sites (kept within it)
		const edges = [];
		for ( const a of T.nodes.values() ) for ( const b of a.out ) {

			const L = Math.hypot( b.x - a.x, b.z - a.z ), r = Math.hypot( a.x, a.z );
			if ( L > 45 && r > 300 && r < 800 && used.every( ( u ) => Math.hypot( u.x - a.x, u.z - a.z ) > 260 ) ) edges.push( [ a, b, L ] );

		}

		if ( edges.length ) {

			const [ a, b, L ] = edges[ Math.floor( this.rand() * edges.length ) ];
			const leash = { x: a.x, z: a.z, r: 380 };
			for ( const sd of [ L * 0.7, L * 0.25 ] ) this.convoy.push( T.add( { kind: 'technical', from: a, to: b, s: sd, cruise: 10.5, hostile: true, obj: 'B', leash } ) );
			for ( const v of this.convoy ) if ( v ) v.leash = leash;

		}

		const heavy = this.rec( 'bldg' );
		this.objs = [
			{ id: 'A', name: 'TECHNICAL', kind: 'veh', refs: [ this.vA ], task: 'TGT A, TECHNICAL PARKED IN A WALLED COURTYARD. MARKPOINT A. CLEARED HOT.' },
			{ id: 'B', name: 'CONVOY', kind: 'mover', refs: this.convoy, task: 'TGT B, TWO TECHNICALS MOVING THROUGH THE NEIGHBOURHOOD. MARKPOINT B. CLEARED HOT.' },
			{ id: 'C', name: 'WEAPONS CACHE', kind: 'bldg', refs: [ this.cache ], task: `TGT C, WEAPONS CACHE IN THE MARKED BUILDING. ${ heavy } REQUESTED. CLEARED HOT.` },
			{ id: 'D', name: 'FUEL BOWSER', kind: 'veh', refs: [ this.vD ], task: 'TGT D, FUEL BOWSER IN THE DEPOT YARD. CIVILIAN VAN OUTSIDE THE WALL. CLEARED HOT.' },
		];

	}

	// ---------------------------------------------------------------- scenario: convoy

	// two technicals and two trucks of ammunition at the kerb of a long street; at the start they pull out
	// and drive a real route out of the area. One that gets past 1150 m has escaped.
	build_convoy() {

		const T = this.traffic;
		let e = null, path = null;
		for ( let k = 0; k < 30 && ! path; k ++ ) {

			e = this.pickEdge( 62, 250, 550 );
			path = this.walk( e[ 0 ], e[ 1 ], { outward: true } );

		}

		const [ a, b ] = e, L = T.edgeLen( a, b );
		const kinds = [ 'technical', 'truck', 'truck', 'technical' ], ids = [ 'A', 'B', 'B', 'C' ];
		const vs = kinds.map( ( kind, k ) => this.parkOn( a, b, Math.max( 4, L - 12 - k * 12 ), { kind, engine: 0.8, hostile: true, obj: ids[ k ] } ) );
		vs[ 1 ].cargo = vs[ 2 ].cargo = 'ammo';
		const end = path ? path[ path.length - 1 ] : { x: 1200, z: 0 };
		this.convoyRun = { vs, path, moving: false, escapeR: Math.min( 1150, Math.max( Math.abs( end.x ), Math.abs( end.z ) ) - 40 ) };
		this.spots = [ { x: ( a.x + b.x ) / 2, z: ( a.z + b.z ) / 2 } ];
		const where = compass( ( a.x + b.x ) / 2, ( a.z + b.z ) / 2 );
		this.objs = [
			{ id: 'A', name: 'LEAD TECHNICAL', kind: 'mover', refs: [ vs[ 0 ] ], task: `TGT A, CONVOY STAGING IN THE ${ where } OF YOUR AREA. MARKPOINT A. HOLD UNTIL DEPARTURE.` },
			{ id: 'B', name: 'AMMUNITION TRUCKS', kind: 'mover', refs: [ vs[ 1 ], vs[ 2 ] ], task: 'TGT B, TWO TRUCKS CARRYING AMMUNITION. EXPECT SECONDARIES.' },
			{ id: 'C', name: 'REAR TECHNICAL', kind: 'mover', refs: [ vs[ 3 ] ], task: 'TGT C, THE REAR TECHNICAL.' },
		];
		// The departure is announced on the net, and varies on each replay.
		const wait = Math.floor( fr( 21, 39 ) );
		for ( const o of this.objs ) o.cleared = () => this.convoyRun.moving;
		this.onStart.push( () => {

			this.departure = this.t() + wait;
			this.msgQ.push( { at: this.departure - 8, who: 'HAMMER', text: 'ENGINES ARE UP. THEY’RE ABOUT TO MOVE.' } );
			this.timers.push( { t: this.departure, fn: () => {

				this.convoyRun.moving = true;
				this.departAll( vs, path, 9.5 );
				this.say( 'HAMMER', 'CONVOY IS MOVING.' );

			} } );

		} );

	}

	// pull parked vehicles out onto their street (smoothly from the kerb into the lane), on `path` where they
	// are on it, else wandering inside the area; followers a little faster so the column closes up
	departAll( list, path, cruise, leash = { x: 0, z: 0, r: 1250 } ) {

		const T = this.traffic;
		list.forEach( ( u, k ) => {

			if ( ! u || ! u.alive || u.disabled ) return;
			if ( u.parked && ! u.from ) {

				if ( ! T.depart( u, cruise ) ) return;
				u.pull = this.kerb( u );

			}

			u.parked = false;
			u.pullT = 0;
			u.cruise = cruise * ( k ? 1.1 : 1 );
			u.speed = Math.max( u.speed, 0.5 );
			u.leash = leash;
			u.route = null;
			if ( path ) {

				const i = path.indexOf( u.to );
				if ( i > 0 && path[ i - 1 ] === u.from ) {

					u.route = path;
					u.routeIndex = i;

				}

			}

		} );

	}

	// ---------------------------------------------------------------- scenario: high-value target

	build_hvt() {

		const T = this.traffic;
		const [ a, b ] = this.pickEdge( 60, 250, 600 ), L = T.edgeLen( a, b );
		const hvt = this.parkOn( a, b, L * 0.6, { kind: 'sedan', tint: WHITE, engine: 0.35, hostile: true, obj: 'A' } );
		const esc = this.parkOn( a, b, L * 0.6 - 9.5, { kind: 'pickup', engine: 0.4, hostile: true, obj: 'B' } );
		this.spots = [ { x: hvt.position.x, z: hvt.position.z } ];
		// look-alikes: white sedans in the traffic and at the kerb
		for ( let k = 0; k < 7; k ++ ) {

			const [ a2, b2 ] = T.randomEdge(), L2 = T.edgeLen( a2, b2 );
			if ( k < 5 ) T.add( { kind: 'sedan', tint: WHITE, from: a2, to: b2, s: 8 + this.rand() * Math.max( 1, L2 - 16 ), cruise: 8 + this.rand() * 4 } );
			else this.parkOn( a2, b2, 8 + this.rand() * Math.max( 1, L2 - 16 ), { kind: 'sedan', tint: WHITE } );

		}

		const H = this.hvt = { v: hvt, esc, stopped: false, moved: false };
		const m = this.addMover( hvt, {
			followers: [ esc ], route: true, cruise: 9.5, wait: [ 110, 160 ],
			onStop: () => {

				H.stopped = true;
				this.say( 'HAMMER', 'TGT VEHICLES HAVE STOPPED AT THE ROADSIDE. PID CONFIRMED. CLEARED HOT.' );

			},
			onMove: () => {

				H.stopped = false;
				if ( H.moved ) this.say( 'HAMMER', 'TGT A IS MOVING AGAIN. HOLD FIRE.' );
				H.moved = true;

			},
			onLeaderDown: () => this.say( 'HAMMER', 'ESCORT IS RUNNING. TGT B, CLEARED HOT.' ),
		} );
		this.objs = [
			{
				id: 'A', name: 'HVT SEDAN', kind: 'mover', refs: [ hvt ], cleared: () => H.stopped,
				task: 'TGT A, WHITE SEDAN AT THE KERB, MARKPOINT A, ESCORT PICKUP BEHIND IT. HVT ON BOARD, FAMILY IN THE HOUSE. MAINTAIN PID, HOLD FIRE UNTIL IT STOPS.',
				mark: () => this.pidMark( 'A', hvt, H.stopped || m.phase === 'stage' ),
			},
			{
				id: 'B', name: 'ESCORT', kind: 'mover', refs: [ esc ],
				task: 'TGT B, THE ESCORT PICKUP. CLEARED HOT.',
				mark: () => this.pidMark( 'B', esc, this.t() - this.activeT < 20 ),
			},
		];
		this.onStart.push( () => this.timers.push( { t: this.t() + fr( 15, 34 ), fn: () => {

			this.go( m );
			this.say( 'HAMMER', 'TGT A IS MOVING, ESCORT FOLLOWING. STAY ON IT.' );

		} } ) );

	}

	// a target's markpoint: exact when the controller has eyes on it; else, while the sensor isn't tracking it,
	// an approximate last-known position now and then (signals, ground observers)
	pidMark( id, v, exact ) {

		if ( ! v.alive ) return [];
		if ( exact ) return [ { id, ref: v, ...this.refPos( v ) } ];
		if ( this.sensor.track === v && ! this.sensor.coasting ) return [];
		const t = this.t(), L = v.lkp || ( v.lkp = { t: - 99, x: 0, z: 0 } );
		if ( t - L.t > 45 ) {

			L.t = t;
			L.x = v.position.x + fr( - 45, 45 );
			L.z = v.position.z + fr( - 45, 45 );

		}

		return t - L.t < 12 ? [ { id: id + ' LKP', approx: true, x: L.x, y: 1, z: L.z } ] : [];

	}

	// ---------------------------------------------------------------- movers (drive, stop at the kerb, wait, drive on)

	// o: path ( from, to ) => nodes: the first drive's destination (then `route` drives); noStop: never stops;
	// stopAt: where on the last street it stops (fraction); followers (drive behind it), route (true: a planned
	// drive ending on a long street; false: wander
	// until `drive` s are up), cruise, drive [ s, s ], wait [ s, s ], leash, phase ('stage' until go()),
	// onStop, onMove, onLeaderDown (the leader destroyed: the followers run)
	addMover( v, o ) {

		const m = { path: o.path || null, noStop: !! o.noStop, stopAt: o.stopAt, v, followers: o.followers || [], phase: o.phase || 'stage', t: 0, route: !! o.route, cruise: o.cruise || 9.5, drive: o.drive || [ 90, 140 ], wait: o.wait || [ 100, 150 ], leash: o.leash || { x: 0, z: 0, r: 1000 }, onStop: o.onStop, onMove: o.onMove, onLeaderDown: o.onLeaderDown };
		this.movers.push( m );
		return m;

	}

	go( m ) {

		const v = m.v;
		if ( ! v.alive || v.disabled ) return;
		m.phase = 'drive';
		m.t = this.t() + fr( m.drive[ 0 ], m.drive[ 1 ] );
		this.departAll( [ v ], null, m.cruise, m.leash );
		// the first drive may have its own destination (m.path), later ones wander
		let path = null;
		if ( v.from && m.path ) {

			path = m.path( v.from, v.to );
			m.path = null;

		} else if ( m.route && v.from ) path = this.walk( v.from, v.to, { length: 1600 } );
		if ( path ) {

			v.route = path;
			v.routeIndex = 1;

		}

		for ( const f of m.followers ) if ( f.alive && ! f.disabled ) {

			this.departAll( [ null, f ], null, m.cruise, m.leash );
			if ( path && f.from ) {

				const r = f.to === path[ 1 ] && f.from === path[ 0 ] ? path : f.to === path[ 0 ] ? [ f.from, ...path ] : null;
				if ( r ) {

					f.route = r;
					f.routeIndex = r.indexOf( f.to );

				}

			}

		}

		if ( m.onMove ) m.onMove();

	}

	updateMovers( dt ) {

		const T = this.traffic, t = this.t();
		// pulling over to the kerb / back into the lane
		for ( const u of T.vehicles ) if ( u.pullT !== undefined && u.pull !== u.pullT ) {

			u.pull += ( u.pullT - u.pull ) * ( 1 - Math.exp( - dt * 0.9 ) );
			if ( Math.abs( u.pull - u.pullT ) < 0.02 ) u.pull = u.pullT;

		}

		for ( const m of this.movers ) {

			const v = m.v, all = [ v, ...m.followers ];
			if ( m.phase === 'down' ) continue;
			if ( ! v.alive || v.disabled ) {

				// the leader is hit: whoever was with it runs
				m.phase = 'down';
				const run = m.followers.filter( ( f ) => f.alive && ! f.disabled );
				if ( run.length ) {

					for ( const f of run ) {

						this.departAll( [ f ], null, 13, { x: f.position.x, z: f.position.z, r: 700 } );
						f.fleeT = 40;
						this.movers.push( { ...m, v: f, followers: [], phase: 'drive', t: t + fr( 50, 90 ), route: false, onLeaderDown: null, onStop: null, onMove: null } );

					}

					if ( m.onLeaderDown ) m.onLeaderDown();

				}

				continue;

			}

			if ( m.phase === 'drive' ) {

				if ( m.noStop ) continue;

				// stop: at the end of the planned drive, or when the time is up on a street long enough
				if ( v.curve || ! v.from ) continue;
				const L = T.edgeLen( v.from, v.to );
				const atEnd = v.route ? v.to === v.route[ v.route.length - 1 ] && v.s > L * ( m.stopAt ?? 0.35 ) : t > m.t && L > 45 && v.s > 8 && v.s < L * 0.6;
				if ( atEnd ) {

					m.phase = 'stopping';
					for ( const u of all ) if ( u.alive ) {

						u.cruise = 0;
						u.pullT = this.kerb( u );

					}

				}

			} else if ( m.phase === 'stopping' ) {

				if ( all.every( ( u ) => ! u.alive || u.disabled || ( u.speed < 0.15 && ( u.curve || Math.abs( u.pull - u.pullT ) < 0.05 ) ) ) ) {

					for ( const u of all ) if ( u.alive ) u.parked = true;
					m.phase = 'stopped';
					m.t = t + fr( m.wait[ 0 ], m.wait[ 1 ] );
					if ( m.onStop ) m.onStop();

				}

			} else if ( m.phase === 'stopped' && t > m.t ) this.go( m );

		}

	}

	// ---------------------------------------------------------------- scenario: troops in contact

	build_tic() {

		const T = this.traffic;
		// the friendlies: three vehicles halted in a column at the kerb
		const [ a, b ] = this.pickEdge( 45, 250, 650 ), L = T.edgeLen( a, b );
		const ffv = [ 'truck', 'pickup', 'truck' ].map( ( kind, k ) => {

			const v = this.parkOn( a, b, L / 2 + ( k - 1 ) * 9.5, { kind, engine: 0.9, tint: [ 0.36, 0.36, 0.27 ] } );
			v.friendly = true;
			return v;

		} );
		const c = T.lanePoint( a, b, L / 2, 0 );
		const ff = this.ff = { x: c.x, z: c.z, vehicles: ffv };
		this.spots = [ { x: c.x, z: c.z, r: 150 } ];

		// two technicals 190-330 m out, in different directions, facing the friendlies
		const enemy = [];
		for ( const id of [ 'A', 'B' ] ) {

			const e = this.pickEdge( 25, 0, 1200, ( a2, b2 ) => {

				const mx = ( a2.x + b2.x ) / 2 - c.x, mz = ( a2.z + b2.z ) / 2 - c.z, d = Math.hypot( mx, mz );
				return d > 190 && d < 330 && enemy.every( ( q ) => angDiff( q.ang, Math.atan2( mz, mx ) ) > 0.9 );

			} );
			const [ a2, b2 ] = e, L2 = T.edgeLen( a2, b2 );
			const f = { x: ( b2.x - a2.x ) / L2, z: ( b2.z - a2.z ) / L2 };
			const mx = ( a2.x + b2.x ) / 2, mz = ( a2.z + b2.z ) / 2;
			const toward = f.x * ( c.x - mx ) + f.z * ( c.z - mz ) > 0;
			const v = this.parkOn( a2, b2, L2 * 0.5, { kind: 'technical', engine: 0.75, hostile: true, obj: id }, ! toward );
			enemy.push( { v, id, ang: Math.atan2( mz - c.z, mx - c.x ), d: Math.hypot( mx - c.x, mz - c.z ), dx: mx - c.x, dz: mz - c.z } );
			this.spots.push( { x: mx, z: mz, r: 60 } );

		}

		// the firing point: a building 140-300 m from them, fighters on its roof
		const lot = this.pickLotNear( c.x, c.z, 140, 300, enemy.map( ( q ) => q.v.position ) );
		const fp = lot ? this.cacheBuilding( lot, { secondaries: false, hp: 1.2 } ) : null;
		if ( fp ) this.bldgs.push( fp );

		const desc = ( q ) => `${ Math.round( q.d / 10 ) * 10 } METRES ${ compass( q.dx, q.dz ) } OF FF`;
		this.objs = enemy.map( ( q ) => ( {
			id: q.id, name: 'TECHNICAL', kind: 'veh', refs: [ q.v ],
			task: `TGT ${ q.id }, TECHNICAL WITH A HEAVY MACHINE GUN FIRING ON FF FROM ${ desc( q ) }. DANGER CLOSE APPROVED. CLEARED HOT.`,
			mark: () => this.sparkle( q.id, [ q.v ] ),
		} ) );
		if ( fp ) {

			const dx = fp.cx - c.x, dz = fp.cz - c.z, d = Math.hypot( dx, dz );
			this.objs.push( {
				id: 'C', name: 'FIRING POINT', kind: 'bldg', refs: [ fp ],
				task: `TGT C, MACHINE GUN AND RPG TEAM ON THE ROOF OF A BUILDING ${ Math.round( d / 10 ) * 10 } METRES ${ compass( dx, dz ) } OF FF. DANGER CLOSE APPROVED. CLEARED HOT.`,
				mark: () => this.sparkle( 'C', [ fp ] ),
			} );

		}

		// the firefight: the technicals' DShKs and the roof's PKM on the friendlies, the friendlies' M2s back
		const ffTarget = () => {

			const alive = ffv.filter( ( v ) => v.alive );
			if ( ! alive.length ) return null;
			const v = alive[ Math.floor( Math.random() * alive.length ) ];
			return { x: v.position.x + fr( - 5, 5 ), y: 0.5, z: v.position.z + fr( - 5, 5 ) };

		};

		for ( const q of enemy ) this.gunners.push( this.gunner( { from: () => q.v.alive && ! q.v.disabled ? { x: q.v.position.x, y: 2.5, z: q.v.position.z } : null, to: ffTarget, rate: 0.09, tracer: 4 } ) );
		const roof = fp ? () => {

			if ( fp.dead ) return null;
			const ux = c.x - fp.cx, uz = c.z - fp.cz, l = Math.hypot( ux, uz ) || 1, r = Math.min( fp.fp.hu, fp.fp.hv ) * 0.75;
			return { x: fp.cx + ux / l * r, y: fp.height + 1.1, z: fp.cz + uz / l * r };

		} : null;
		if ( roof ) this.gunners.push( this.gunner( { from: roof, to: ffTarget, rate: 0.075, tracer: 5, burst: [ 8, 18 ] } ) );
		const enemyTarget = () => {

			const t = [ ...enemy.filter( ( q ) => q.v.alive ).map( ( q ) => ( { x: q.v.position.x, y: 1, z: q.v.position.z } ) ), ...( roof && roof() ? [ roof() ] : [] ) ];
			if ( ! t.length ) return null;
			const p = t[ Math.floor( Math.random() * t.length ) ];
			return { x: p.x + fr( - 7, 7 ), y: p.y, z: p.z + fr( - 7, 7 ) };

		};

		for ( const v of ffv ) this.gunners.push( this.gunner( { from: () => v.alive ? { x: v.position.x, y: 2.7, z: v.position.z } : null, to: enemyTarget, rate: 0.11, tracer: 4, pause: [ 3, 9 ] } ) );
		// RPGs from the roof now and then
		if ( roof ) {

			const rpg = () => {

				const a3 = roof(), b3 = ffTarget();
				if ( a3 && b3 && this.mode === 'play' ) this.rpg( a3, { x: b3.x + fr( - 12, 12 ), y: 0.3, z: b3.z + fr( - 12, 12 ) } );
				this.timers.push( { t: this.t() + fr( 18, 34 ), fn: rpg } );

			};

			this.onStart.push( () => this.timers.push( { t: this.t() + fr( 8, 15 ), fn: rpg } ) );

		}

		this.opening = `${ this.platform.callsign }, HAMMER 21. TROOPS IN CONTACT. FRIENDLIES IN THREE VEHICLES AT MARKPOINT FF, UNDER FIRE.`;

	}

	// the JTAC's IR pointer on a target ("sparkle"): its markpoint once he has it on, 40 s after the talk-on
	sparkle( id, refs ) {

		const o = this.active();
		if ( ! o || o.id !== id || this.t() - this.activeT < 40 ) return [];
		if ( ! o.sparkled ) {

			o.sparkled = true;
			this.say( 'HAMMER', `SPARKLE ON TGT ${ id }. MARKPOINT ${ id }.` );

		}

		return refs.filter( ( r ) => this.refAlive( r ) ).map( ( r ) => ( { id, ref: r, ...this.refPos( r ) } ) );

	}

	// a machine gun: bursts of `burst` rounds `rate` s apart, every `tracer`-th a tracer, pauses between
	gunner( o ) {

		return { burst: [ 5, 12 ], pause: [ 2.5, 7 ], speed: 820, spread: 0.006, ...o, next: 0, left: 0, n: 0 };

	}

	updateGunners() {

		if ( this.mode !== 'play' && this.mode !== 'free' ) return;
		const t = this.t();
		for ( const g of this.gunners ) {

			if ( t < g.next ) continue;
			const a = g.from(), b = a && g.to();
			if ( ! a || ! b ) {

				g.next = t + 2;
				g.left = 0;
				continue;

			}

			if ( g.left <= 0 ) {

				g.left = Math.round( fr( g.burst[ 0 ], g.burst[ 1 ] ) );
				g.n = Math.floor( Math.random() * g.tracer );
				g.next = t + fr( g.pause[ 0 ], g.pause[ 1 ] );
				g.aim = b;
				continue;

			}

			g.left --;
			g.n ++;
			g.next = t + g.rate * fr( 0.85, 1.15 );
			this.muzzle( a, 1 );
			if ( g.n % g.tracer === 0 ) this.tracer( a, g.aim, g.speed, g.spread );

		}

	}

	muzzle( a, s ) {

		this.blast.spawn( a.x + fr( - 0.1, 0.1 ), a.y, a.z + fr( - 0.1, 0.1 ), { life: fr( 0.03, 0.06 ), s0: 0.45 * s, s1: 0.8 * s, gr: 12, T0: 1.95, T1: 1.9, cr: 0, a0: 1, type: 2, fin: 0.001, drag: 0, wf: 0 } );

	}

	// a tracer from a to b: ballistic, aimed with the drop, burning out at the end
	tracer( a, b, speed, spread ) {

		const d = Math.hypot( b.x - a.x, b.y - a.y, b.z - a.z ), e = d * spread;
		const bx = b.x + fg() * e, by = b.y + fg() * e * 0.5, bz = b.z + fg() * e;
		const t = Math.hypot( bx - a.x, by - a.y, bz - a.z ) / speed;
		this.blast.frag( a.x, a.y, a.z, ( bx - a.x ) / t, ( by - a.y ) / t + 4.9 * t, ( bz - a.z ) / t, { kind: 2, T0: 1.9, cool: 0.2, drag: 0.02, life: t * 1.6 + 0.3 } );

	}

	// an RPG: the launch flash and its back-blast, the motor's smoky streak, a small blast where it lands
	rpg( a, b ) {

		const bl = this.blast, d = Math.hypot( b.x - a.x, b.y - a.y, b.z - a.z ), sp = 140, tt = d / sp;
		this.muzzle( a, 2.5 );
		for ( let i = 0; i < 6; i ++ ) bl.spawn( a.x + fr( - 1, 1 ), a.y + fr( 0, 0.6 ), a.z + fr( - 1, 1 ), { vx: ( a.x - b.x ) / d * fr( 2, 6 ), vy: fr( 0.5, 2 ), vz: ( a.z - b.z ) / d * fr( 2, 6 ), life: fr( 5, 9 ), s0: 0.6, s1: fr( 2.5, 4 ), gr: 1.2, T0: 0.62, T1: 0.43, cr: 1, a0: 0.55, type: 0, fin: 0.02, drag: 1.6, buoy: 0.5, wf: 1 } );
		bl.frag( a.x, a.y, a.z, ( b.x - a.x ) / tt, ( b.y - a.y ) / tt + 4.9 * tt, ( b.z - a.z ) / tt, { kind: 1, T0: 1.9, cool: 0, drag: 0, life: tt + 0.05 } );
		this.timers.push( { t: this.t() + tt, fn: () => this.explode( b.x, 0, b.z, 'AMMO', 0.4 ) } );

	}

	// ---------------------------------------------------------------- scenario: shoot and scoot

	build_scoot() {

		const T = this.traffic;
		const [ a, b ] = this.pickEdge( 45, 300, 700 ), L = T.edgeLen( a, b );
		const v = this.parkOn( a, b, L * 0.5, { kind: 'pickup', engine: 0.25, hostile: true, obj: 'A' } );
		v.launcher = true;
		this.spots = [ { x: v.position.x, z: v.position.z } ];
		// other pickups on the same streets
		T.spawnTraffic( 10, [ 'pickup' ] );
		T.spawnParked( 6, [ 'pickup' ] );
		const S = this.scoot = { v, launched: false, poo: null };
		const m = this.addMover( v, {
			phase: 'hide', cruise: 11, drive: [ 80, 130 ], wait: [ 90, 140 ], leash: { x: v.position.x, z: v.position.z, r: 550 },
			onStop: () => this.say( 'HAMMER', 'IF YOU HAVE THE LAUNCHER, IT HAS STOPPED. CLEARED HOT.' ),
			onMove: () => S.moved ? this.say( 'HAMMER', 'LAUNCHER MOVING AGAIN, PER YOUR FEED.' ) : ( S.moved = true ),
		} );
		this.objs = [ {
			id: 'A', name: 'ROCKET LAUNCHER', kind: 'mover', refs: [ v ], cleared: () => S.launched,
			task: 'TGT A, ROCKET TEAM WITH A PICKUP SOMEWHERE IN YOUR AREA. EXPECT A LAUNCH. NO PID YET, HOLD FIRE.',
			mark: () => {

				if ( ! S.launched ) return [];
				if ( this.t() - S.poo.t < 75 ) return [ { id: 'POO', approx: true, x: S.poo.x, y: 1, z: S.poo.z } ];
				return this.pidMark( 'A', v, false );

			},
		} ];
		this.onStart.push( () => this.timers.push( { t: this.t() + fr( 25, 40 ), fn: () => this.launchRockets( m ) } ) );

	}

	// the ripple: four rockets off the bed, a second and a half apart, the back-blast's dust hanging over
	// the point of origin; the counter-battery radar's estimate of it; then the team runs
	launchRockets( m ) {

		const S = this.scoot, v = S.v, bl = this.blast;
		if ( ! v.alive ) return;
		const az = Math.atan2( v.position.z, v.position.x ) + fr( - 0.4, 0.4 ), el = 42 * D2R;
		const dx = Math.cos( az ) * Math.cos( el ), dy = Math.sin( el ), dz = Math.sin( az ) * Math.cos( el );
		for ( let k = 0; k < 4; k ++ ) this.timers.push( { t: this.t() + k * 1.5, fn: () => {

			if ( ! v.alive ) return;
			const x = v.position.x, z = v.position.z;
			this.muzzle( { x, y: 1.8, z }, 3.5 );
			this.agcKick( x, 2, z, 8, 0.25 );
			bl.frag( x, 1.9, z, dx * 230, dy * 230, dz * 230, { kind: 1, T0: 1.95, cool: 0, drag: 0, life: 5 } );
			for ( let i = 0; i < 9; i ++ ) bl.spawn( x - dx * fr( 1, 4 ), fr( 0.6, 2.2 ), z - dz * fr( 1, 4 ), { vx: - dx * fr( 4, 12 ) + fr( - 2, 2 ), vy: fr( 0.5, 3 ), vz: - dz * fr( 4, 12 ) + fr( - 2, 2 ), life: fr( 25, 45 ), s0: fr( 1, 1.8 ), s1: fr( 5, 9 ), gr: 0.5, T0: fr( 0.55, 0.68 ), T1: 0.43, cr: 0.4, a0: fr( 0.55, 0.75 ), type: 0, fin: 0.02, drag: 2, buoy: fr( 0.3, 0.8 ), wf: 1 } );

		} } );
		v.engine = 1;
		S.launched = true;
		S.poo = { x: v.position.x + fr( - 70, 70 ), z: v.position.z + fr( - 70, 70 ), t: this.t() };
		this.timers.push( { t: this.t() + 6, fn: () => this.say( 'HAMMER', 'ROCKET LAUNCH IN YOUR AREA. RADAR POINT OF ORIGIN, MARKPOINT POO, GOOD TO ONE HUNDRED METRES. FIND THE LAUNCHER. CLEARED HOT.' ) } );
		this.timers.push( { t: this.t() + fr( 22, 32 ), fn: () => this.go( m ) } );

	}

	// the street route from edge a -> b to the street ga - gb (breadth first over the street graph), or null. It
	// may arrive from either end: from gb it ends on gb -> ga (the other side of the street)
	pathTo( a, b, ga, gb ) {

		const prev = new Map( [ [ b, a ] ] ), q = [ b ];
		while ( q.length && ! prev.has( ga ) ) {

			const n = q.shift();
			for ( const m of n.out ) if ( ! prev.has( m ) && m !== a ) {

				prev.set( m, n );
				q.push( m );

			}

		}

		if ( ga === a ) return gb === b ? [ a, b ] : null;
		if ( ! prev.has( ga ) ) return null;
		const path = [ ga ];
		for ( let n = ga; n !== b; ) {

			n = prev.get( n );
			path.unshift( n );

		}

		path.unshift( a );
		if ( path[ path.length - 2 ] !== gb && ! path.includes( gb ) ) path.push( gb );
		return path;

	}

	// ---------------------------------------------------------------- scenario: car bomb

	// a checkpoint near the centre held by two friendly vehicles; a white box truck loaded with explosives in a
	// street 550-850 m away drives at it through the traffic. Hit, its charge goes up (a blast far bigger than the
	// weapon's); if it gets within 30 m of the checkpoint it detonates there.
	build_vbied() {

		const T = this.traffic;
		const [ ca, cb ] = this.pickEdge( 35, 40, 320 ), Lc = T.edgeLen( ca, cb );
		const ffv = [ 'truck', 'pickup' ].map( ( kind, k ) => {

			const v = this.parkOn( ca, cb, Lc * 0.5 + ( k ? - 5 : 5 ), { kind, engine: 0.85, tint: [ 0.36, 0.36, 0.27 ] } );
			v.friendly = true;
			return v;

		} );
		const c = T.lanePoint( ca, cb, Lc * 0.5, 0 );
		this.ff = { x: c.x, z: c.z, vehicles: ffv };
		this.spots = [ { x: c.x, z: c.z, r: 300 } ];
		const [ a, b ] = this.pickEdge( 30, 0, 1200, ( a2, b2 ) => {

			const d = Math.hypot( ( a2.x + b2.x ) / 2 - c.x, ( a2.z + b2.z ) / 2 - c.z );
			return d > 550 && d < 850;

		} );
		const L = T.edgeLen( a, b );
		const v = this.parkOn( a, b, L * 0.5, { kind: 'truck', tint: WHITE, engine: 0.3, hostile: true, obj: 'A' } );
		v.vbied = true;
		// other white trucks on the road
		for ( let k = 0; k < 5; k ++ ) {

			const [ a2, b2 ] = T.randomEdge(), L2 = T.edgeLen( a2, b2 );
			T.add( { kind: 'truck', tint: WHITE, from: a2, to: b2, s: 8 + this.rand() * Math.max( 1, L2 - 16 ), cruise: 7 + this.rand() * 3 } );

		}

		const m = this.addMover( v, { cruise: 9, noStop: true, leash: { x: 0, z: 0, r: 1250 }, path: ( f, t ) => this.pathTo( f, t, ca, cb ) } );
		const VB = this.vb = { v, c, m, goT: Infinity, callT: 0 };
		const dx = v.position.x - c.x, dz = v.position.z - c.z;
		this.objs = [ {
			id: 'A', name: 'VBIED', kind: 'mover', refs: [ v ], cleared: () => m.phase !== 'stage',
			task: `TGT A, WHITE BOX TRUCK LOADED AS A CAR BOMB, ${ Math.round( Math.hypot( dx, dz ) / 50 ) * 50 } METRES ${ compass( dx, dz ) } OF THE CHECKPOINT, MARKPOINT A. IT WILL DRIVE AT THE CHECKPOINT. STOP IT FIRST. CLEARED HOT ONCE IT MOVES.`,
			mark: () => this.pidMark( 'A', v, m.phase === 'stage' || this.t() - VB.goT < 25 ),
		} ];
		this.opening = `${ this.platform.callsign }, HAMMER 21. CHECKPOINT AT MARKPOINT FF. INTELLIGENCE REPORTS A VBIED TARGETING IT.`;
		this.onStart.push( () => {

			this.departure = this.t() + fr( 24, 42 );
			this.timers.push( { t: this.departure, fn: () => {

				this.go( m );
				VB.goT = VB.callT = this.t();
				this.say( 'HAMMER', 'THE TRUCK IS MOVING TOWARD THE CHECKPOINT.' );

			} } );

		} );

	}

	updateVbied() {

		const VB = this.vb;
		if ( ! VB || this.mode !== 'play' || VB.m.phase !== 'drive' || ! VB.v.alive ) return;
		const v = VB.v, d = Math.hypot( v.position.x - VB.c.x, v.position.z - VB.c.z ), t = this.t();
		if ( t - VB.callT > 20 ) {

			VB.callT = t;
			this.say( 'HAMMER', `VBIED ${ Math.round( d / 50 ) * 50 } METRES FROM THE CHECKPOINT.` );

		}

		if ( d < 30 ) {

			// it got there
			v.detonated = v.escaped = true;
			this.traffic.kill( v, v.position.x, v.position.z );
			this.vehicleFire( v );
			this.enemyBlast = true;
			this.vbiedBlast( v, false );
			this.enemyBlast = false;
			if ( this.sensor.track === v ) this.sensor.breakTrack();
			this.say( 'HAMMER', 'VBIED DETONATED AT THE CHECKPOINT! FRIENDLY CASUALTIES!' );
			this.endAt = t + 12;

		}

	}

	// the charge: a fireball and a blast far beyond the weapon's (a ton of explosives in the cargo box)
	vbiedBlast( v, struck = true ) {

		const x = v.position.x, z = v.position.z;
		this.explode( x, 0.9, z, 'GBU12', 3.2 );
		this.fireball( x, 2, z, 2.4 );
		this.shockRing( x, z, 45, 3.2 );
		const W = WEAPONS.GBU12;
		this.applyDamage( x, z, { ...W, veh: { k: 22, p: 40, f: 160 }, ppl: { k: 30, p: 55, f: 180 }, civB: 9, cache: () => 0 }, null, 0 );
		if ( struck ) this.msgQ.push( { at: this.t() + 3, who: 'HAMMER', text: 'THE CHARGE WENT UP. VBIED DESTROYED.' } );

	}

	// ---------------------------------------------------------------- scenario: arms handover

	// a truck of weapons and the buyers' pickup drive from two sides to a quiet street, stop nose to tail and
	// transfer the load; then they split up in different directions. Cleared once they meet (PID: the handover);
	// one GPS bomb can take both while they're parked together. A civilian van stands at the kerb near them.
	build_meet() {

		const T = this.traffic;
		const [ ga, gb ] = this.pickEdge( 60, 300, 650 ), L = T.edgeLen( ga, gb );
		const mp = T.lanePoint( ga, gb, L * 0.5, 0 );
		this.spots = [ { x: mp.x, z: mp.z, r: 300 } ];
		const starts = [];
		const from = () => {

			const [ a, b ] = this.pickEdge( 30, 0, 1200, ( a2, b2 ) => {

				const x = ( a2.x + b2.x ) / 2 - mp.x, z = ( a2.z + b2.z ) / 2 - mp.z, d = Math.hypot( x, z );
				return d > 380 && d < 650 && starts.every( ( q ) => angDiff( q, Math.atan2( z, x ) ) > 1.3 );

			} );
			starts.push( Math.atan2( ( a.z + b.z ) / 2 - mp.z, ( a.x + b.x ) / 2 - mp.x ) );
			return [ a, b, T.edgeLen( a, b ) ];

		};

		const [ a1, b1, L1 ] = from(), [ a2, b2, L2 ] = from();
		const truck = this.parkOn( a1, b1, L1 * 0.5, { kind: 'truck', engine: 0.3, hostile: true, obj: 'A' } );
		const pick = this.parkOn( a2, b2, L2 * 0.5, { kind: 'pickup', engine: 0.3, hostile: true, obj: 'B' } );
		this.parkOn( ga, gb, Math.min( L - 4, L * 0.85 ), { kind: 'van' } );
		const M = this.meet = { met: false, at: 0, ga, gb };
		const arrived = () => {

			if ( ++ M.at === 2 && ! M.met ) {

				M.met = true;
				this.say( 'HAMMER', 'BOTH VEHICLES AT THE MEETING POINT. HANDOVER IN PROGRESS, PID CONFIRMED. CLEARED HOT.' );

			}

		};

		const left = () => {

			if ( M.met && ! M.split ) {

				M.split = true;
				this.say( 'HAMMER', 'THEY ARE SPLITTING UP. STAY WITH THE TRUCK.' );

			}

		};

		const mt = this.addMover( truck, { cruise: 9, route: true, stopAt: 0.55, wait: [ 80, 110 ], path: ( f, t ) => this.pathTo( f, t, ga, gb ), onStop: arrived, onMove: left } );
		const mpk = this.addMover( pick, { cruise: 10, route: true, stopAt: 0.3, wait: [ 80, 110 ], path: ( f, t ) => this.pathTo( f, t, ga, gb ), onStop: arrived, onMove: left } );
		this.objs = [
			{ id: 'A', name: 'ARMS TRUCK', kind: 'veh', wpn: this.loadout.includes( 'GBU38' ) ? 'GBU-38' : undefined, refs: [ truck ], cleared: () => M.met,
				task: 'TGT A, TRUCK CARRYING WEAPONS TO A HANDOVER, MARKPOINT A. TGT B, THE BUYERS IN A PICKUP, COMING FROM ANOTHER SIDE. HOLD FIRE UNTIL THEY MEET.',
				mark: () => this.pidMark( 'A', truck, ! M.met || this.t() - this.activeT < 15 ) },
			{ id: 'B', name: 'BUYERS', kind: 'mover', refs: [ pick ], cleared: () => M.met,
				task: 'TGT B, THE BUYERS\' PICKUP. CLEARED HOT.',
				mark: () => this.pidMark( 'B', pick, ! M.met ) },
		];
		this.onStart.push( () => {

			const first = this.rand() < 0.5 ? mt : mpk;
			this.timers.push( { t: this.t() + fr( 8, 16 ), fn: () => {

				this.go( first );
				this.say( 'HAMMER', first === mt ? 'TRUCK IS ROLLING. PICKUP STILL PARKED.' : 'CHANGE OF PLAN. PICKUP IS LEAVING FIRST.' );

			} } );
			this.timers.push( { t: this.t() + fr( 19, 29 ), fn: () => this.go( first === mt ? mpk : mt ) } );

		} );

	}

	// ---------------------------------------------------------------- people

	// E: fighters loading a technical in a street, civilians standing near it (who move off after a while);
	//    left alone, the fighters board and the technical drives away
	// F: a group of fighters on a rooftop
	// and civilians around the neighbourhood (groups talking, people walking)
	async spawnPeople( people ) {

		this.people = people;
		const T = this.traffic, fr2 = ( a, b ) => a + ( b - a ) * this.rand();
		const used = this.spots.map( ( u ) => ( { x: u.x, z: u.z } ) );
		const far = ( x, z, d = 220 ) => used.every( ( u ) => Math.hypot( u.x - x, u.z - z ) > d );

		// ---- E
		let edge = null;
		for ( let k = 0; PEOPLE_TASKING && this.scenario === 'overwatch' && k < 400 && ! edge; k ++ ) {

			const [ a, b ] = T.randomEdge( 40 );
			const r = Math.hypot( a.x, a.z );
			if ( r > 280 && r < 750 && far( a.x, a.z ) ) edge = [ a, b ];

		}

		if ( edge ) {

			const [ a, b ] = edge;
			const L = T.edgeLen( a, b ), s = L * 0.5, half = T.graph ? T.graph.width( a, b ) / 2 : 4;
			const p = T.lanePoint( a, b, s, half - 1.1 );
			const yaw = Math.atan2( - ( b.z - a.z ), b.x - a.x );
			this.vE = T.add( { kind: 'technical', x: p.x, z: p.z, yaw, engine: 0.7, hostile: true, obj: 'E' } );
			const fx = ( b.x - a.x ) / L, fz = ( b.z - a.z ) / L, nx = - fz, nz = fx;
			const fighters = [];
			for ( let k = 0; k < 4; k ++ ) {

				// around the truck on the road: at the tailgate (loading), by the doors, at the front
				const slot = [ [ - 3.9, 0.2 ], [ - 3.5, - 0.9 ], [ 0.8, - 2.0 ], [ 3.8, 0.3 ] ][ k ];
				const along = slot[ 0 ] + fr2( - 0.25, 0.25 ), side = half - 1.1 + slot[ 1 ] + fr2( - 0.2, 0.2 );
				const x = a.x + fx * ( s + along ) + nx * side, z = a.z + fz * ( s + along ) + nz * side;
				fighters.push( await people.spawn( { sex: 'm', role: 'fighter', x, z, yaw: Math.atan2( p.x - x, p.z - z ), behaviour: k % 2 ? 'talk' : 'idle' } ) );

			}

			// civilians a few metres up the street (inside the Hellfire's radius at first)
			const civ = [];
			for ( let k = 0; k < 2; k ++ ) {

				const x = a.x + fx * ( s + 10 + k * 1.2 ) + nx * ( half + 0.7 ), z = a.z + fz * ( s + 10 + k * 1.2 ) + nz * ( half + 0.7 );
				civ.push( await people.spawn( { sex: k ? 'f' : 'm', role: 'civilian', x, z, yaw: Math.atan2( - fx, - fz ), behaviour: 'talk' } ) );

			}

			this.sceneE = { fighters, civ, edge, away: { x: a.x + fx * ( s + 60 ) + nx * ( half + 0.7 ), z: a.z + fz * ( s + 60 ) + nz * ( half + 0.7 ) } };
			used.push( { x: p.x, z: p.z } );
			this.allObjs.push( { id: 'E', name: 'FIGHTERS AT A TECHNICAL', refs: [ this.vE, ...fighters ], task: 'TGT E, FIGHTERS LOADING A TECHNICAL IN THE STREET. CIVILIANS NEARBY, WAIT FOR THEM TO CLEAR. CLEARED HOT.' } );

		}

		// ---- F
		const roofs = this.city.structures.filter( ( b ) => ! b.ruin && b.obs && b.h > 5 && b.h < 11 && b.hu > 4 && b.hv > 4 && Math.hypot( b.x, b.z ) > 280 && Math.hypot( b.x, b.z ) < 750 && far( b.x, b.z ) );
		const roof = PEOPLE_TASKING && this.scenario === 'overwatch' ? roofs[ Math.floor( this.rand() * roofs.length ) ] : null;
		if ( roof ) {

			// a clear spot on the roof (away from the stair tower, tanks and dish, and the parapet), then the
			// group around it, each clear of the clutter and of each other
			const clear = ( x, z, r ) => roof.obs.every( ( o ) => Math.hypot( o.x - x, o.z - z ) > o.r + r );
			const onRoof = ( u, v ) => ( { x: roof.x + roof.f.x * u + roof.n.x * v, z: roof.z + roof.f.z * u + roof.n.z * v } );
			let c = onRoof( 0, 0 );
			for ( let k = 0; k < 60; k ++ ) {

				const q = onRoof( fr2( - 1, 1 ) * Math.max( 0, roof.hu - 2.6 ), fr2( - 1, 1 ) * Math.max( 0, roof.hv - 2.6 ) );
				if ( clear( q.x, q.z, 2 ) ) {

					c = q;
					break;

				}

			}

			const group = [], spots = [];
			for ( let k = 0; k < 5; k ++ ) {

				let x = c.x, z = c.z;
				for ( let j = 0; j < 40; j ++ ) {

					const a = fr2( 0, 6.283 ), r = fr2( 0.6, 2 );
					const tx = c.x + Math.cos( a ) * r, tz = c.z + Math.sin( a ) * r;
					const lu = ( tx - roof.x ) * roof.f.x + ( tz - roof.z ) * roof.f.z, lv = ( tx - roof.x ) * roof.n.x + ( tz - roof.z ) * roof.n.z;
					if ( Math.abs( lu ) < roof.hu - 0.7 && Math.abs( lv ) < roof.hv - 0.7 && clear( tx, tz, 0.4 ) && spots.every( ( s ) => Math.hypot( s.x - tx, s.z - tz ) > 0.75 ) ) {

						x = tx;
						z = tz;
						break;

					}

				}

				spots.push( { x, z } );
				const p = await people.spawn( { sex: 'm', role: 'fighter', x, z, y: roof.h, yaw: fr2( 0, 6.3 ), behaviour: [ 'talk', 'idle', 'crouch', 'talk', 'nervous' ][ k ] } );
				p.onRoof = true;
				group.push( p );

			}

			used.push( { x: roof.x, z: roof.z } );
			this.roofF = roof;
			this.allObjs.push( { id: 'F', name: 'FIGHTERS ON A ROOF', refs: group, task: 'TGT F, GROUP OF FIGHTERS ON A ROOFTOP. MARKPOINT F. CLEARED HOT.' } );

		}

		// ---- civilians around the neighbourhood (fewer where there is fighting)
		// Reuse three of the street groups for short walks to and from open shops.
		const shops = ( this.city.entrances || [] ).filter( ( [ p ] ) =>
			far( p.x, p.z ) && ( ! this.ff || Math.hypot( p.x - this.ff.x, p.z - this.ff.z ) > 400 ) );
		for ( let k = 0, n = this.scenario === 'tic' ? 5 : 9; k < n; k ++ ) {

			if ( k < 3 && shops.length ) {

				const path = shops.splice( Math.floor( this.rand() * shops.length ), 1 )[ 0 ];
				const p = await people.spawn( { sex: k % 2 ? 'm' : 'f', role: 'civilian', ...path[ 0 ], yaw: 0 } );
				p.shop = { path, wait: 2 + k * 5, phase: 'outside' };
				continue;

			}
			const [ a, b ] = T.randomEdge( 30, 800 );
			const L = T.edgeLen( a, b ), half = T.graph ? T.graph.width( a, b ) / 2 : 4;
			const fx = ( b.x - a.x ) / L, fz = ( b.z - a.z ) / L, s = fr2( 6, L - 6 );
			const x = a.x + fx * s - fz * ( half + 0.7 ), z = a.z + fz * s + fx * ( half + 0.7 );
			if ( this.ff && Math.hypot( x - this.ff.x, z - this.ff.z ) < 400 ) continue;
			const n = 1 + Math.floor( this.rand() * 3 );
			for ( let j = 0; j < n; j ++ ) {

				const p = await people.spawn( { sex: this.rand() < 0.6 ? 'm' : 'f', role: 'civilian', x: x + fx * j * 1.1, z: z + fz * j * 1.1, yaw: Math.atan2( - fz, - fx ) + ( j % 2 ) * Math.PI, behaviour: n > 1 ? 'talk' : 'idle' } );
				// some walk along the street
				if ( n === 1 && this.rand() < 0.6 ) people.goTo( p, x + fx * fr2( 25, 60 ) * ( this.rand() < 0.5 ? 1 : - 1 ), z + fz * fr2( 25, 60 ), 'walk', 'idle' );

			}

		}

	}

	// which objectives this sortie is tasked with: 'vehicles' (A B C D) or 'people' (E F A C)
	selectSortie( kind ) {

		if ( this.scenario !== 'overwatch' ) return false;
		const ids = kind === 'people' ? [ 'E', 'F', 'A', 'C' ] : [ 'A', 'B', 'C', 'D' ];
		const objs = ids.map( ( id ) => this.allObjs.find( ( o ) => o.id === id ) ).filter( Boolean );
		if ( objs.length < 2 ) return false;
		this.sortie = kind;
		this.objs = objs;
		for ( const o of this.objs ) o.done = false;
		return true;

	}

	// a detailed two-storey house at the back of its plot, as its own meshes (it is destroyed on its own)
	// secondaries: a weapons cache (cooks off when destroyed); hp: what it takes (Weapons.js cache damage)
	cacheBuilding( lot, { secondaries = true, hp = 1.5 } = {} ) {

		const yard = Math.min( 8, lot.d * 0.4 ), m = 1.0;
		const bw = lot.w - 2 * m, bd = lot.d - yard - m;
		const ry = Math.atan2( - lot.n.x, - lot.n.z );
		const xdir = { x: Math.cos( ry ), z: - Math.sin( ry ) };
		const front = this.lotPoint( lot, 0, - 0.5 + yard / lot.d );
		const spec = makeBuildingSpec( this.rand, { w: bw, d: bd, sides: [ 'plain', 'blank', 'plain', 'blank' ], detail: 1, floors: 2, damage: 0.25, style: this.city.pickStyle ? this.city.pickStyle( this.rand ) : 'plaster' } );
		// the theatre's look, so the target doesn't stand out from the houses around it
		if ( this.city.tint ) {

			spec.tint = this.city.tint( spec.tint );
			spec.trimTint = this.city.tint( spec.trimTint );
			spec.roofTint = this.city.tint( [ 0.62, 0.6, 0.56 ] );

		}
		spec.collapse = null;
		const B = new Builder();
		B.pushAt( front.x - xdir.x * bw / 2, 0, front.z - xdir.z * bw / 2, ry );
		const out = new BuildingBuilder( B ).build( spec, this.rand );
		B.pop();
		const group = new Group();
		group.name = 'cache';
		this.addMeshes( B, group );
		this.app.scene.add( group );
		const c = this.lotPoint( lot, 0, - 0.5 + ( yard + bd / 2 ) / lot.d );
		const y = this.lotPoint( lot, 0, - 0.5 + yard * 0.5 / lot.d );
		const fp = { x: c.x, z: c.z, hu: bw / 2, hv: bd / 2, f: lot.f, n: lot.n };
		return { group, yard: { x: y.x, z: y.z, yaw: Math.atan2( - lot.f.z, lot.f.x ) }, position: new Vector3( c.x, out.height, c.z ), cx: c.x, cz: c.z, fp, height: out.height, hp, dead: false, cache: true, secondaries, len: Math.max( bw, bd ) };

	}

	updateSceneE() {

		const E = this.sceneE, o = this.objs.find( ( x ) => x.id === 'E' );
		if ( ! E || ! o || this.mode !== 'play' || this.active() !== o || o.done ) return;
		const t = this.t() - this.activeT;
		if ( ! E.civGone && t > 45 ) {

			E.civGone = true;
			for ( const p of E.civ ) if ( p.alive ) this.people.goTo( p, E.away.x, E.away.z, 'walk', 'talk' );
			this.say( 'HAMMER', 'CIVILIANS MOVING AWAY FROM TGT E.' );

		}

		if ( ! E.left && t > 150 && this.vE.alive ) {

			E.left = true;
			for ( const p of E.fighters ) if ( p.alive ) {

				p.boarded = this.vE;
				p.group.visible = false;
				if ( p.rifle ) p.rifle.visible = false;

			}

			this.traffic.depart( this.vE, 9.5, { x: this.vE.position.x, z: this.vE.position.z, r: 500 } );
			this.say( 'HAMMER', 'FIGHTERS BOARDING. TGT E IS MOVING.' );

		}

	}

	// ---------------------------------------------------------------- objectives

	refAlive( r ) {

		return r.cache ? ! r.dead : r.alive && ! r.escaped;

	}

	refPos( r ) {

		if ( r.cache ) return { x: r.cx, y: r.height + 1, z: r.cz };
		return { x: r.position.x, y: r.position.y + ( r.model ? 2.2 : 2.4 ), z: r.position.z };

	}

	active() {

		return this.objs.find( ( o ) => ! o.done ) || null;

	}

	// cleared hot on the active target (free play: anything goes)
	cleared() {

		if ( this.rescue ) return false;
		if ( this.mode !== 'play' ) return true;
		const o = this.active();
		if ( ! o || o.cleared === undefined ) return true;
		return typeof o.cleared === 'function' ? o.cleared() : !! o.cleared;

	}

	markpoints() {

		if ( this.mode !== 'play' ) return [];
		if ( this.rescue ) {

			const ch = this.rescue.current;
			return [ { id: ch.id, ff: true, ref: ch.van, ...this.refPos( ch.van ) } ];

		}
		const out = [];
		if ( this.ff ) out.push( { id: 'FF', ff: true, x: this.ff.x, y: 2, z: this.ff.z } );
		const o = this.active();
		if ( ! o ) return out;
		if ( o.mark ) return out.concat( o.mark() );
		return out.concat( o.refs.filter( ( r ) => this.refAlive( r ) && ( ! r.group || r.group.visible ) ).map( ( r ) => ( { id: o.id, ref: r, ...this.refPos( r ) } ) ) );

	}

	// slew to the active markpoint (locking onto its vehicle on arrival); none yet: to the friendlies
	cue() {

		if ( this.rescue ) return this.rescue.cue( this );
		const mps = this.markpoints();
		const m = mps.find( ( p ) => ! p.ff ) || mps.find( ( p ) => p.ff );
		if ( ! m ) {

			this.sensor.noTrackT = this.t();
			return false;

		}

		if ( m.ref ) this.sensor.cueTo( () => this.refPos( m.ref ), m.ref.cache ? null : m.ref );
		else this.sensor.cueTo( () => ( { x: m.x, z: m.z } ), null );
		return true;

	}

	start() {

		this.mode = 'play';
		this.startT = this.t();
		if ( this.rescue ) {

			this.say( 'DISPATCH', 'THREE BEACONS. MATCH THE CLINIC CODE BEFORE THE BATTERY DIES.' );
			this.rescue.cue( this, false );
			this.sensor.setZoomStage( 2 );
			return;

		}
		this.assignment = new Assignment( this );
		this.say( 'HAMMER', this.opening || `${ this.platform.callsign }, HAMMER 21. TYPE 2 CONTROL.` );
		this.announced = this.objs[ 0 ].id;
		this.activeT = this.t();
		this.msgQ.push( { at: this.t() + 2.2, who: 'HAMMER', text: this.objs[ 0 ].task } );
		for ( const f of this.onStart ) f();
		this.timers.push( { t: this.t() + 1.2, fn: () => {

			if ( this.cue() ) this.timers.push( { t: this.t() + 2.2, fn: () => {

				// Respect a zoom chosen during the opening camera move.
				if ( ! this.sensor.zoomChanged ) this.sensor.setZoomStage( 2 );

			} } );

		} } );

	}

	checkObjectives() {

		for ( const o of this.objs ) {

			if ( o.done || ! o.refs.length || o.refs.some( ( r ) => this.refAlive( r ) ) ) continue;
			o.done = true;
			o.escaped = o.refs.filter( ( r ) => r.escaped ).length;
			const detonated = o.refs.some( ( r ) => r.detonated );
			if ( detonated || o.escaped ) this.app.comms?.queue( this, 'warning', detonated ? 'friendly' : 'escaped', 0, 5 );
			if ( this.app.comms && ! detonated && ! o.escaped ) this.app.comms.destroyed( this, o.id );
			else this.msgQ.push( {
				at: this.t() + 2.4, who: 'HAMMER',
				text: detonated ? `TGT ${ o.id } REACHED ITS TARGET.` : o.escaped ? `TGT ${ o.id } HAS LEFT THE AREA.` : `GOOD HITS. TGT ${ o.id } DESTROYED.`,
				stationCall: detonated ? null : o.escaped ? 'escaped' : 'confirmed',
			} );
			const n = this.active();
			if ( n ) {

				if ( n.id !== this.announced ) {

					this.announced = n.id;
					this.activeT = this.t() + 5.2;
					this.msgQ.push( { at: this.t() + 5.2, who: 'HAMMER', text: n.task } );

				}

			} else {

				const esc = this.objs.some( ( x ) => x.escaped );
				const complete = this.app.comms ? 'TASKING COMPLETE. RTB.' : 'ALL TARGETS DESTROYED. GOOD WORK, RTB.';
				this.msgQ.push( { at: this.t() + 5.2, who: 'HAMMER', text: esc ? 'TASKING COMPLETE, NOT ALL TARGETS STOPPED. RTB.' : complete } );
				this.endAt = this.t() + 9;

			}

		}

	}

	outOfPosition() {

		return this.heli && Math.abs( this.sensor.losAz() ) > ( WEAPONS[ this.wpn ].guide === 'gun' ? 86 : 20 );

	}

	// Both the cockpit RUN key and a blocked shot can start the same turn.
	requestTurn( automatic = false ) {

		if ( ! this.sensor.runIn() ) return;
		if ( this.app.comms && this.outOfPosition() ) this.app.comms.reposition( this, automatic );
		else {

			this.say( 'PILOT', 'TURNING IN.' );
			this.app.comms?.queue( this, 'pilot', 'turning' );

		}

	}

	// the pilot's calls: turning in, in constraints (the nose within 20 deg of the line of sight), breaking off
	updatePilot() {

		if ( ! this.heli || this.mode !== 'play' ) return;
		const a = this.sensor.ac;
		if ( a.phase !== this.phaseSeen ) {

			if ( a.phase === 'break' ) {

				this.say( 'PILOT', 'BREAKING LEFT. COMING BACK AROUND.' );
				this.app.comms?.queue( this, 'pilot', 'turning' );

			}
			this.phaseSeen = a.phase;
			this.inConstraints = false;

		}

		if ( a.phase === 'runin' && ! this.inConstraints && Math.abs( this.sensor.losAz() ) < 18 ) {

			this.inConstraints = true;
			this.say( 'PILOT', 'IN CONSTRAINTS.' );
			this.app.comms?.queue( this, 'pilot', 'steady' );

		}

	}

	// convoy vehicles getting past the edge of the area: gone
	updateConvoy() {

		const C = this.convoyRun;
		if ( ! C ) return;
		for ( const v of C.vs ) {

			if ( ! v.alive || v.escaped || Math.max( Math.abs( v.position.x ), Math.abs( v.position.z ) ) < C.escapeR ) continue;
			v.escaped = true;
			v.parked = true;
			v.mesh.visible = false;
			v.position.set( 1e5, 0, 1e5 );
			if ( this.sensor.track === v ) this.sensor.breakTrack();
			this.say( 'HAMMER', 'A CONVOY VEHICLE HAS LEFT THE AREA.' );

		}

	}

	// ---------------------------------------------------------------- weapons

	footDist( b, x, z ) {

		return OsmCity.footDist( b, x, z );

	}

	civStructures() {

		return this.city.structures.filter( ( b ) => ! b.ruin );

	}

	// collateral at the SPI for weapon W: civilians (vehicles, structures, people) inside its radii, and
	// friendly vehicles inside its danger close range
	cde( W ) {

		const S = this.sensor.spi;
		let civ = 0, ff = 0;
		for ( const v of this.traffic.vehicles ) {

			if ( ! v.alive || v.hostile || v.escaped ) continue;
			const d = Math.hypot( v.position.x - S.x, v.position.z - S.z );
			if ( v.friendly ) ff += d < W.dc ? 1 : 0;
			else if ( d < W.cde ) civ ++;

		}

		for ( const b of this.civStructures() ) if ( this.footDist( b, S.x, S.z ) < W.cdeB && ! this.bldgs.some( ( c ) => this.footDist( c.fp, b.x, b.z ) < 1 ) ) civ ++;
		if ( this.people ) for ( const p of this.people.near( S.x, S.z, W.cde ) ) if ( p.alive && p.role === 'civilian' ) civ ++;
		return { civ, ff };

	}

	// fire: 'idle' | 'empty' | 'busy' (the gun firing) | 'hold' (not cleared) | 'limits' (outside the gun's
	// turret limits / the missile's constraints: the pilot turns in) | 'confirm' (CDE / danger close) | 'fired'
	tryFire() {

		if ( this.mode !== 'play' && this.mode !== 'free' ) return 'idle';
		if ( this.rescue ) {

			if ( this.mode === 'play' ) this.rescue.send( this );
			return 'idle';

		}
		const id = this.wpn, W = WEAPONS[ id ], t = this.t();
		if ( this.ammo[ id ] <= 0 ) {

			this.app.comms?.queue( this, 'ammo', 'empty' );
			const o = this.loadout.find( ( x ) => this.ammo[ x ] > 0 );
			if ( o ) this.wpn = o;
			return 'empty';

		}

		if ( t < this.coolUntil ) return 'busy';
		if ( ! this.cleared() ) {

			if ( t - this.holdSaid > 5 ) {

				this.holdSaid = t;
				this.say( 'HAMMER', 'NEGATIVE, HOLD FIRE. YOU ARE NOT CLEARED.' );
				this.app.station?.call( 'deny' );
				this.app.comms?.reply( this );

			}

			return 'hold';

		}

		// a helicopter: the gun's turret turns 86 deg either side, a Hellfire needs the nose within 20 deg
		if ( this.outOfPosition() ) {

			this.requestTurn( true );
			return 'limits';

		}

		if ( this.mode === 'play' ) {

			const c = this.cde( W ), o = this.active();
			// danger close is consented once per target; civilians every time
			const dc = c.ff > 0 && ! ( o && this.dcAck === o.id + id );
			if ( ( c.civ > 0 || dc ) && ! ( this.confirmUntil > t ) ) {

				this.confirmUntil = t + 2.6;
				this.app.comms?.queue( this, 'warning', c.civ > 0 ? 'near' : 'close', 0, 2.5 );
				return 'confirm';

			}

			if ( c.ff > 0 && o ) this.dcAck = o.id + id;

		}

		this.confirmUntil = 0;
		this.launch( id );
		return 'fired';

	}

	launch( id ) {

		const W = WEAPONS[ id ];
		const shot = this.app.comms?.beginShot( this, W.guide === 'gun' );
		if ( W.guide === 'gun' ) {

			// a burst: up to the burst limit, `rate` s apart, one aiming error for all of it
			const n = Math.min( this.burst, this.ammo[ id ] ), before = { ...this.st };
			this.app.comms?.audio.burst( n, W.rate );
			const S = this.sensor, slant = S.slant();
			const bias = { x: fg() * W.bias * slant, z: fg() * W.bias * slant };
			for ( let k = 0; k < n; k ++ ) {

				this.ammo[ id ] --;
				const g = { last: k === n - 1, before, bias, shot };
				if ( k === 0 ) this.fireRound( id, g );
				else this.timers.push( { t: this.t() + k * W.rate, fn: () => this.fireRound( id, g ) } );

			}

			this.st.rounds += n;
			this.coolUntil = this.t() + n * W.rate + 0.25;
			this.app.jolt = 0.12;
			return;

		}

		this.ammo[ id ] --;
		this.st.shots ++;
		const tof = this.fireRound( id, null, shot );
		this.app.jolt = 0.3;
		if ( this.heli ) this.app.comms?.audio.missile();
		else if ( W.style === 'missile' ) this.app.station?.call( 'rifle' );
		this.me( this.heli ? `RIFLE. TOF ${ Math.round( tof ) }.` : `${ W.call } TTI ${ Math.round( tof ) }.` );

	}

	tofOf( W, slant ) {

		// a shell slows down along its flight
		if ( W.decel ) return Math.max( W.tofMin, slant / Math.max( 300, W.speed - W.decel * slant ) );
		return Math.max( W.tofMin, slant / W.speed );

	}

	// g (a gun round): { last: the burst's last round, before: the stats when the burst began, bias: its aiming error }
	fireRound( id, g = null, shot = g?.shot ) {

		const W = WEAPONS[ id ], S = this.sensor;
		const start = S.ac.pos.clone();
		start.y -= this.heli ? 2.5 : 4;
		const ax = S.spi.x, az = S.spi.z;
		const slant = start.distanceTo( new Vector3( ax, S.spiY, az ) );
		const tof = this.tofOf( W, slant );
		let ox = fg() * W.cep * 0.85, oz = fg() * W.cep * 0.85;
		const guided = isLaser( W );
		let ctrl;
		if ( W.guide === 'gun' ) {

			// Gun rounds always use the manual sight position, including queued rounds.
			ox = g.bias.x + fg() * W.disp * slant;
			oz = g.bias.z + fg() * W.disp * slant;

		}

		// a GPS weapon, a shell: the scatter is in the aim point from the start (a laser seeker adds it at the spot)
		const aim = new Vector3( ax + ( guided ? 0 : ox ), 0, az + ( guided ? 0 : oz ) );
		if ( W.guide === 'gun' ) ctrl = start.clone().lerp( aim, 0.5 ).add( new Vector3( 0, slant * W.loft, 0 ) );
		else {

			// lofted less from closer in
			const loft = W.loft * Math.min( 1, slant / 6000 );
			ctrl = W.style === 'missile' ? start.clone().lerp( aim, 0.25 ).add( new Vector3( 0, loft, 0 ) ) : start.clone().lerp( aim, 0.55 ).add( new Vector3( 0, loft, 0 ) );

		}

		this.inflight.push( { type: id, W, t: 0, tof, start, aim, aimY: S.spiY, ctrl, pos: start.clone(), prev: start.clone(), ox, oz, g, shot, objBefore: this.objs.filter( ( o ) => ! o.done ).map( ( o ) => o.id ) } );
		return tof;

	}

	updateWeapons( dt ) {

		const S = this.sensor;
		for ( let i = this.inflight.length - 1; i >= 0; i -- ) {

			const w = this.inflight[ i ], W = w.W;
			w.t += dt;
			const u = w.t / w.tof;
			if ( isLaser( W ) && u > W.lase ) {

				// the seeker on the laser spot: the aim point moves to it at a limited rate (less near the end)
				const tx = S.spi.x + w.ox, tz = S.spi.z + w.oz, rem = w.tof - w.t;
				const vmax = rem < ( W.style === 'missile' ? 0.8 : 1.2 ) ? W.slew[ 1 ] : W.slew[ 0 ];
				const dx = tx - w.aim.x, dz = tz - w.aim.z, d = Math.hypot( dx, dz ), st = Math.min( d, vmax * dt );
				if ( d > 1e-6 ) {

					w.aim.x += dx / d * st;
					w.aim.z += dz / d * st;

				}

				w.aimY += ( S.spiY - w.aimY ) * Math.min( 1, dt * 3 );

			}

			w.prev.copy( w.pos );
			// Accelerate the visible pass without changing the countdown or impact time.
			const missile = W.style === 'missile', progress = Math.min( u, 1 );
			const uu = missile ? progress * progress : progress;
			const a = ( 1 - uu ) * ( 1 - uu ), b = 2 * ( 1 - uu ) * uu, c = uu * uu, C = w.ctrl;
			w.pos.set( a * w.start.x + b * C.x + c * w.aim.x, a * w.start.y + b * C.y + c * w.aimY, a * w.start.z + b * C.z + c * w.aim.z );
			// A fleeting glint just before impact, with no long trail down the screen.
			const showStreak = W.style === 'bomb' || ( missile && w.tof - w.t < 0.09 );
			if ( u > 0.02 && u < 1 && showStreak ) {

				// A short exposure, independent of frame rate. End the trail before the flash.
				const exposure = missile ? 0.003 : 0.014;
				const tail = w.pos.clone().lerp( w.prev, Math.min( 1, exposure / Math.max( dt, 1e-5 ) ) );
				this.blast.streak( w.pos, tail, missile ? 1.2 : 0.9 );

			}
			if ( u >= 1 ) {

				this.inflight.splice( i, 1 );
				this.impact( w );

			}

		}

		this.lasing = this.inflight.some( ( w ) => isLaser( w.W ) && w.t / w.tof > w.W.lase );

	}

	impact( w ) {

		const W = w.W, gun = W.guide === 'gun';
		const x = w.aim.x, z = w.aim.z;
		let y = 0, hitB = null, surface;
		for ( const c of this.bldgs ) if ( ! c.dead && this.footDist( c.fp, x, z ) < 0.01 ) {

			hitB = c;
			y = c.height;

		}

		if ( ! hitB ) for ( const v of this.traffic.vehicles ) if ( v.alive && Math.hypot( v.position.x - x, v.position.z - z ) < 2.4 ) {

			surface = DEBRIS.METAL;
			y = 0.9;
			break;

		}

		// on a roof: it goes off up there
		if ( ! hitB && y === 0 ) for ( const b of this.civStructures() ) {

			if ( b.h > y && Math.abs( b.x - x ) < 40 && Math.abs( b.z - z ) < 40 && this.footDist( b, x, z ) < 0.01 ) y = b.h;

		}

		// the direction it came in from (an oblique hit throws its ejecta downrange)
		const dv = new Vector3().subVectors( w.pos, w.prev );
		const hl = Math.hypot( dv.x, dv.z ), dl = dv.length();
		const dir = dl > 0 && hl / dl > 0.25 ? { x: dv.x / hl, z: dv.z / hl } : null;
		const before = gun ? w.g.before : { ...this.st };
		this.explode( x, y, z, w.type, undefined, dir, surface );
		this.applyDamage( x, z, W, hitB, y );
		// a burst: its effects called once, after its last round
		if ( gun && ! w.g.last ) return;
		this.lastImpact = this.t();
		if ( W.obscure.s > 0 ) this.lastImpactAt = { x, z, type: w.type, s: W.obscure.s, r: W.obscure.r, t: this.t() };
		if ( ! gun ) this.me( 'SPLASH.' );
		const st = this.st;
		const civP = st.civP - before.civP, fighters = st.fighters - before.fighters;
		const civ = ( st.civV - before.civV ) + ( st.civB - before.civB ) + civP, host = st.hostile - before.hostile;
		const frat = st.frat - before.frat;
		const radio = this.app.comms;
		if ( frat || civ ) {

			const warning = frat ? 'friendly' : 'civ';
			this.app.station?.call( warning );
			radio?.queue( this, 'warning', warning, 0, 5 );

		} else if ( ! gun ) radio?.queue( this, 'impact', 'hit', 0, 1 );
		this.timers.push( { t: this.t() + 2.6, fn: () => {

			if ( frat > 0 ) return;
			const done = this.objs.filter( ( o ) => o.done && w.objBefore.includes( o.id ) );
			if ( civ > 0 ) this.say( 'HAMMER', civP > 0 ? `CHECK FIRE. ${ civP } CIVILIAN${ civP > 1 ? 'S' : '' } DOWN.` : st.civV > before.civV ? 'CHECK FIRE. CIVILIAN VEHICLE STRUCK.' : 'CHECK FIRE. CIVILIAN STRUCTURE HIT.' );
			else if ( done.length === 0 && radio ) {

				radio.outcome( this, w.shot, host > 0 || fighters > 0 );

			} else if ( done.length === 0 && ( ! gun || host > 0 ) ) this.say( 'HAMMER', host > 0 ? 'HOSTILE VEHICLE DESTROYED. TASKING UNCHANGED.' : fighters > 0 ? `${ fighters } FIGHTER${ fighters > 1 ? 'S' : '' } DOWN. SQUIRTERS, TRACK THEM.` : 'NO EFFECTS ON TARGET. TGT INTACT.' );
			if ( this.ammoLeft() === 0 && this.inflight.length === 0 && this.active() ) {

				this.me( 'WINCHESTER. NO ORDNANCE REMAINING.' );
				radio?.queue( this, 'ammo', 'empty', 0, 5 );
				this.endAt = this.t() + 6;

			}

		} } );

	}

	applyDamage( x, z, W, hitB, y = 0 ) {

		const V = W.veh, L = W.ppl;
		if ( this.people ) {

			for ( const p of this.people.near( x, z, L.f ) ) {

				if ( ! p.alive || p.boarded ) continue;
				// a roof or a street apart: the walls and the roof slab shield most of it
				const dy = p.position.y - y, d = Math.hypot( p.position.x - x, p.position.z - z, Math.abs( dy ) > 2.5 ? dy * 3 : dy );
				if ( d < L.k || ( d < L.p && Math.random() < 0.5 ) ) {

					if ( this.people.kill( p, x, z, d ) ) {

						if ( p.role === 'civilian' ) this.st.civP ++;
						else this.st.fighters ++;

					}

				} else if ( p.onRoof ) this.people.setBehaviour( p, 'crouch' );
				else this.people.flee( p, x, z );

			}

		}

		// vehicles: damage adds up, 1 destroys, half disables
		for ( const v of this.traffic.vehicles ) {

			if ( ! v.alive || v.escaped ) continue;
			const d = Math.hypot( v.position.x - x, v.position.z - z );
			const dmg = d < V.k ? V.dk ?? 1 : d < V.p ? V.dp ?? ( Math.random() < 0.6 ? 1 : 0.5 ) : 0;
			if ( dmg > 0 ) {

				v.dmg = ( v.dmg || 0 ) + dmg;
				if ( v.dmg >= 1 ) this.killVehicle( v, x, z );
				else if ( v.dmg >= 0.5 ) this.disableVehicle( v );
				else v.fleeT = 30;

			} else if ( d < V.f ) v.fleeT = 30;

		}

		for ( const c of this.bldgs ) {

			if ( c.dead ) continue;
			const fd = c === hitB ? 0 : this.footDist( c.fp, x, z );
			const dmg = W.cache( fd );
			if ( dmg > 0 ) {

				c.hp -= dmg;
				if ( c.hp <= 0 ) this.destroyCache( c );
				else if ( dmg >= 0.2 ) this.smoulder( c.cx, c.height, c.cz, 60 );

			}

		}

		// civilian structures: heavy damage counts (once per building)
		for ( const b of this.civStructures() ) {

			if ( this.civHit.has( b ) ) continue;
			if ( b === this.roofF ) continue; // the fighters' rooftop position is the target
			if ( this.bldgs.some( ( c ) => this.footDist( c.fp, b.x, b.z ) < 1 ) ) continue;
			if ( this.footDist( b, x, z ) < W.civB ) {

				this.civHit.add( b );
				this.st.civB ++;
				this.smoulder( b.x, Math.min( 4, b.h ), b.z, 90 );

			}

		}

	}

	killVehicle( v, ex, ez ) {

		if ( ! this.traffic.kill( v, ex, ez ) ) return;
		if ( this.people ) for ( const p of this.people.people ) if ( p.boarded === v && p.alive ) {

			p.alive = false;
			p.behaviour = 'dead';
			this.st.fighters ++;

		}
		const direct = v.wreck === 'shatter';
		this.vehicleFire( v );
		this.debrisField( v, ex, ez, direct ? 1 : 0.45 );
		this.wreckSpray( v, ex, ez, direct ? 1 : 0.5 );
		// a car bomb: its charge
		if ( v.vbied ) this.timers.push( { t: this.t() + fr( 0.08, 0.25 ), fn: () => this.vbiedBlast( v ) } );
		else if ( v.kind === 'platform' ) this.timers.push( { t: this.t() + 0.35, fn: () => this.platformBlast( v.position.x, v.position.z ) } );
		else if ( v.kind === 'bowser' ) this.timers.push( { t: this.t() + fr( 0.4, 0.9 ), fn: () => this.fuelBlast( v.position.x, v.position.z ) } );
		// a truck of ammunition: its load cooking off
		else if ( v.cargo === 'ammo' ) this.cookoff( v.position.x, 1.4, v.position.z, 16, 0.6, 2 );
		// the fuel tank going up a few seconds later, sometimes
		else if ( Math.random() < 0.35 ) this.timers.push( { t: this.t() + fr( 2, 6 ), fn: () => this.fireball( v.position.x, 0.8, v.position.z, 0.6 ) } );
		// a technical's ammunition for the heavy machine gun popping in the fire
		if ( v.kind === 'technical' ) this.cookoff( v.position.x, 1.3, v.position.z, fr( 14, 28 ), 0.15, 1.2, 0.35 );
		if ( v.hostile ) this.st.hostile ++;
		else if ( v.friendly && this.enemyBlast ) this.st.ffLost = ( this.st.ffLost || 0 ) + 1;
		else if ( v.friendly ) {

			this.st.frat ++;
			this.say( 'HAMMER', 'CEASE FIRE, CEASE FIRE! FRIENDLY CASUALTIES!' );
			this.endAt = this.t() + 7;

		} else this.st.civV ++;

	}

	// what the vehicle throws when it goes: dark pieces, burning pieces trailing smoke (they keep
	// burning where they land), hot embers, glass
	wreckSpray( v, ex, ez, amount ) {

		const bl = this.blast;
		const x = v.position.x, z = v.position.z;
		const ax = x - ex, az = z - ez, al = Math.hypot( ax, az ) || 1;
		const away = Math.atan2( az / al, ax / al );
		for ( let i = 0, n = Math.round( 34 * amount + 8 ); i < n; i ++ ) {

			const az2 = al > 0.5 ? away + fg() * 1.1 : fr( 0, 6.283 ), el = fr( 15, 75 ) * D2R, sp = fr( 6, 24 ) * Math.sqrt( amount );
			bl.frag( x, 0.9, z, Math.cos( el ) * Math.cos( az2 ) * sp, Math.sin( el ) * sp, Math.cos( el ) * Math.sin( az2 ) * sp, { kind: 0, T0: fr( 0.6, 0.9 ), cool: 0.3, drag: fr( 0.2, 0.5 ), life: 15, mat: Math.random() < 0.8 ? DEBRIS.METAL : DEBRIS.CHAR, dk: fr( 0.4, 0.9 ) } );

		}

		for ( let i = 0, n = Math.round( 3 * amount + 2 ); i < n; i ++ ) {

			const az2 = fr( 0, 6.283 ), el = fr( 35, 80 ) * D2R, sp = fr( 8, 20 ) * Math.sqrt( amount );
			bl.frag( x, 1.0, z, Math.cos( el ) * Math.cos( az2 ) * sp, Math.sin( el ) * sp, Math.cos( el ) * Math.sin( az2 ) * sp, { kind: 1, T0: fr( 1.2, 1.5 ), cool: 0.15, drag: 0.15, life: 15 } );

		}

		// the body's panels: bonnet, doors, a roof skin, tumbling (in their paint, scorched)
		for ( let i = 0, n = Math.round( 5 * amount + 2 ); i < n; i ++ ) {

			const az2 = al > 0.5 ? away + fg() * 1.2 : fr( 0, 6.283 ), el = fr( 30, 80 ) * D2R, sp = fr( 7, 20 ) * Math.sqrt( amount );
			bl.frag( x + fr( - 1, 1 ), 1.1, z + fr( - 1, 1 ), Math.cos( el ) * Math.cos( az2 ) * sp, Math.sin( el ) * sp, Math.cos( el ) * Math.sin( az2 ) * sp, { kind: 5, sz: fr( 0.35, 0.8 ), T0: fr( 0.48, 0.6 ), cool: 0.4, drag: fr( 0.4, 0.9 ), life: 20, dk: fr( 0.3, 0.8 ) } );

		}

		// embers drifting up from the burning shell
		for ( let i = 0, n = Math.round( 30 * amount + 10 ); i < n; i ++ ) {

			bl.spawn( x + fr( - 1.5, 1.5 ), fr( 0.5, 2 ), z + fr( - 1, 1 ), { vx: fr( - 2, 2 ), vy: fr( 2, 8 ), vz: fr( - 2, 2 ), life: fr( 1.5, 4 ), s0: 0.06, s1: 0.04, gr: 1, T0: fr( 1.3, 1.7 ), T1: 0.5, cr: 0.6, a0: 1, drag: 0.8, buoy: 1.5, wf: 1, type: 2 } );

		}

	}

	// a small fire on the ground: short flames, a thin smoke, the glow of the embers under it
	// tyre: a tyre burning (thick black smoke, for many minutes)
	burn( x, y, z, size, life, tyre = false ) {

		if ( this.burners.length > 90 ) this.burners.shift();
		this.burners.push( { x, y, z, size, life, tyre, age: 0, af: Math.random(), as: Math.random() } );
		this.blast.spawn( x, y + 0.05, z, { life, s0: size * 1.2, s1: size * 0.8, gr: 0.05, T0: 1.25, T1: 0.6, cr: 2 / life, a0: 0.9, drag: 5, wf: 0, type: 2 } );

	}

	updateBurners( dt ) {

		const bl = this.blast;
		for ( let i = this.burners.length - 1; i >= 0; i -- ) {

			const b = this.burners[ i ];
			b.age += dt;
			if ( b.age > b.life ) {

				this.burners.splice( i, 1 );
				continue;

			}

			const k = Math.min( 1, ( b.life - b.age ) / ( b.life * 0.3 ) ) * ( 0.7 + 0.3 * Math.sin( b.age * 7 + i ) );
			b.af += 14 * k * dt;
			while ( b.af >= 1 ) {

				b.af -= 1;
				bl.spawn( b.x + fr( - 0.3, 0.3 ) * b.size, b.y + fr( 0, 0.2 ), b.z + fr( - 0.3, 0.3 ) * b.size, { vx: fr( - 0.3, 0.3 ), vy: fr( 1, 2.5 ), vz: fr( - 0.3, 0.3 ), life: fr( 0.35, 0.8 ), s0: b.size * 0.7, s1: b.size * fr( 1.2, 1.8 ), gr: 3, T0: fr( 1.3, 1.65 ), T1: 0.6, cr: 3.5, a0: 0.85, type: 1, fin: 0.03, drag: 2, buoy: 5, wf: 0.4 } );

			}

			b.as += ( b.tyre ? 2.6 : 1.6 ) * k * dt;
			while ( b.as >= 1 ) {

				b.as -= 1;
				// (the smoke is hot only just over the flames: near the air temperature a few metres up)
				if ( b.tyre ) bl.spawn( b.x, b.y + 0.5, b.z, { vx: fr( - 0.4, 0.4 ), vy: fr( 1.5, 3 ), vz: fr( - 0.4, 0.4 ), life: fr( 9, 16 ), s0: b.size * 1.1, s1: b.size * fr( 6, 10 ), gr: 0.35, T0: fr( 0.6, 0.68 ), T1: 0.43, cr: 1.2, a0: 0.55, type: 0, fin: 0.1, drag: 1.1, buoy: 1.4, wf: 1, dk: 1 } );
				else bl.spawn( b.x, b.y + 0.6, b.z, { vx: fr( - 0.4, 0.4 ), vy: fr( 1, 2.5 ), vz: fr( - 0.4, 0.4 ), life: fr( 6, 11 ), s0: b.size * 0.8, s1: b.size * fr( 4, 7 ), gr: 0.4, T0: 0.54, T1: 0.43, cr: 1.2, a0: 0.4, type: 0, fin: 0.1, drag: 1.2, buoy: 1, wf: 1, dk: 0.6 } );

			}

		}

	}

	disableVehicle( v ) {

		if ( v.disabled || ! v.alive ) return;
		this.traffic.disable( v );
		const f = this.fx.addFire( v.position.clone(), { size: 0.6, intensity: 0.7, smokeHeight: 20 } );
		this.fx.attach( f, v, new Vector3( 0.8, 0.9, 0 ) );

	}

	// wreckage strewn around a destroyed vehicle (stays): torn panels in its paint, chassis parts, glass
	debrisField( v, ex, ez, amount ) {

		const B = new Builder();
		const cx = v.position.x, cz = v.position.z;
		const ax = cx - ex, az = cz - ez, al = Math.hypot( ax, az ) || 1;
		const n = Math.round( 46 * amount + 12 );
		const tint = [ 0.12, 0.11, 0.1 ];
		const paint = [ 0.17, 0.15, 0.13 ];
		for ( let k = 0; k < n; k ++ ) {

			// mostly thrown away from the blast
			const ang = Math.atan2( az / al, ax / al ) + fg() * 0.9;
			const d = 1.2 + Math.abs( fg() ) * 2.5 * amount + fr( 0, 1 );
			const x = cx + Math.cos( ang ) * d, z = cz + Math.sin( ang ) * d;
			const kind = Math.random();
			const s = fr( 0.08, 0.35 ) * ( Math.random() < 0.12 ? 2.6 : 1 );
			// some pieces still burning (seat foam, tyres, plastics)
			if ( Math.random() < 0.18 * amount ) {

				const size = fr( 0.2, 0.4 ), life = fr( 25, 80 );
				this.timers.push( { t: this.t() + 0.27 + 0.07 * d, fn: () => this.burn( x, 0.1, z, size, life ) } );

			}
			if ( kind < 0.12 ) {

				// a panel that kept some of its paint (door skin, bonnet)
				B.box( 'city', x, 0.03, z, s * fr( 2, 3.2 ), 0.03, s * fr( 1.4, 2.2 ), { ry: fr( 0, 6.3 ), rz: fr( - 0.25, 0.25 ), rx: fr( - 0.2, 0.2 ), tint: paint, data: [ LAYER.PAINT, v.index + k, 0.9, 0.6 ] } );

			} else if ( kind < 0.17 ) {

				// a wheel torn off, lying on its side
				B.cyl( 'city', x, 0, z, 0.3, 0.3, 0.2, { rx: fr( - 0.2, 0.2 ), segs: 16, tint: [ 0.07, 0.07, 0.07 ], data: [ LAYER.RUBBER, v.index, 0, 0 ] } );

			} else if ( kind < 0.5 ) B.box( 'city', x, 0.02 + s * 0.04, z, s * fr( 1, 2.2 ), 0.025, s * fr( 0.6, 1.4 ), { ry: fr( 0, 6.3 ), rz: fr( - 0.15, 0.15 ), tint, data: [ LAYER.PAINT, v.index + k, 0.9, 1 ] } );
			else if ( kind < 0.8 ) B.box( 'city', x, s * 0.12, z, s * 0.9, s * 0.25, s * 0.5, { ry: fr( 0, 6.3 ), rx: fr( - 0.4, 0.4 ), tint: [ 0.3, 0.27, 0.25 ], data: [ LAYER.RUST, v.index + k, 0.9, 1 ] } );
			else B.box( 'city', x, 0.01, z, s * 0.4, 0.01, s * 0.3, { ry: fr( 0, 6.3 ), tint: [ 0.5, 0.55, 0.55 ], data: [ LAYER.GLASS, v.index, 0, 0 ] } );

		}

		// Give the airborne pieces a head start before revealing the settled wreckage.
		this.timers.push( { t: this.t() + 0.36, fn: () => this.addMeshes( B, this.group, { cast: false } ) } );

	}

	// a target building destroyed: the floors heaped inside its walls' stumps, the dust of the collapse, a
	// fire; a cache cooks off
	destroyCache( c = this.cache ) {

		c.dead = true;
		c.deadAt = this.t();
		// what stands there now is the heap (the dust of the collapse and its fire are not on a roof that is gone)
		if ( this.app.heights ) {

			this.app.heights.set( c.fp, c.height * 0.3 );
			this.fx.setHeights( this.app.heights );

		}
		const B = new Builder();
		const F = c.fp;
		const at = ( u, v ) => [ F.x + F.f.x * u + F.n.x * v, F.z + F.f.z * u + F.n.z * v ];
		const spanW = F.hu * 2, spanD = F.hv * 2;
		const wallD = [ LAYER.CONCRETE_WALL, 93, 1, 1 ], wallT = [ 0.85, 0.82, 0.76 ];
		const slabD = [ LAYER.CONCRETE_WALL, 94, 1, 1 ];
		// the collapsed floors heaped inside the footprint
		rubbleHeap( B, c.cx, c.cz, Math.min( spanW, spanD ) * 0.62, c.height * 0.3, { rand: this.rand, seed: 91 } );
		rubbleHeap( B, c.cx + fr( - 2, 2 ), c.cz + fr( - 2, 2 ), Math.min( spanW, spanD ) * 0.35, c.height * 0.22, { rand: this.rand, seed: 92 } );
		// wall stumps along the outline: broken low, one corner left standing higher
		const tall = Math.floor( fr( 0, 4 ) );
		const corners = [ at( - F.hu, - F.hv ), at( F.hu, - F.hv ), at( F.hu, F.hv ), at( - F.hu, F.hv ) ];
		for ( let e = 0; e < 4; e ++ ) {

			const [ ax, az ] = corners[ e ], [ bx, bz ] = corners[ ( e + 1 ) % 4 ];
			const len = Math.hypot( bx - ax, bz - az ), ux = ( bx - ax ) / len, uz = ( bz - az ) / len;
			for ( let u = 0; u < len; ) {

				const w = Math.min( len - u, fr( 0.8, 2.6 ) );
				const nearTall = e === tall && u < 4;
				const h = nearTall ? fr( 0.45, 0.75 ) * c.height : Math.random() < 0.25 ? 0 : fr( 0.3, 2.4 );
				if ( h > 0.1 ) {

					const m = u + w / 2;
					B.box( 'city', ax + ux * m, h / 2, az + uz * m, w, h, 0.3, { ry: Math.atan2( - uz, ux ), tint: wallT, data: wallD } );
					// a jagged top: a shorter piece on one side
					B.box( 'city', ax + ux * ( u + w * 0.25 ), h + 0.25, az + uz * ( u + w * 0.25 ), w * 0.45, 0.5, 0.3, { ry: Math.atan2( - uz, ux ), rz: fr( - 0.2, 0.2 ), tint: wallT, data: wallD } );

				}

				u += w;

			}

		}

		// slabs fallen in, leaning on the heap, rebar out of their broken edges
		for ( let k = 0; k < 5; k ++ ) {

			const [ sx, sz ] = at( fr( - F.hu + 2, F.hu - 2 ), fr( - F.hv + 2, F.hv - 2 ) ), w = fr( 2, 4.5 ), d = fr( 1.5, 3 );
			const tilt = fr( 0.25, 0.7 ) * ( Math.random() < 0.5 ? - 1 : 1 );
			B.box( 'city', sx, fr( 0.6, 1.8 ), sz, w, 0.22, d, { ry: fr( 0, 6.3 ), rz: tilt, tint: wallT, data: slabD } );
			for ( let j = 0; j < 4; j ++ ) B.rod( 'city', [ sx + fr( - 1, 1 ), fr( 0.5, 2 ), sz + fr( - 1, 1 ) ], [ sx + fr( - 2, 2 ), fr( 1, 3 ), sz + fr( - 2, 2 ) ], 0.01, 0.01, { segs: 4, tint: [ 0.45, 0.35, 0.3 ], data: [ LAYER.RUST, 95, 1, 1 ] } );

		}

		const rubble = new Group();
		this.addMeshes( B, rubble );
		rubble.visible = false;
		this.app.scene.add( rubble );
		// the floors give way a moment after the blast and the building comes down on itself (Strike.updateCollapses)
		this.collapses.push( { c, rubble, t: 0, delay: fr( 0.3, 0.7 ), dur: Math.sqrt( 2 * c.height / 9.8 ) * 1.6, span: Math.max( spanW, spanD ), done: false } );
		// the dust of the collapse rolling out, the fire inside
		this.dustCloud( c.cx, c.cz, Math.max( spanW, spanD ), 1.6 );
		this.fx.addFire( new Vector3( c.cx, c.height * 0.2, c.cz ), { size: c.secondaries ? 2.4 : 1.6, smokeHeight: 80 } );
		if ( c.secondaries ) {

			this.cookoff( c.cx, 1.5, c.cz, 24, 1 );
			this.msgQ.push( { at: this.t() + 3.5, who: 'HAMMER', text: 'SECONDARIES. GOOD EFFECTS ON THE CACHE.' } );

		} else this.msgQ.push( { at: this.t() + 3.5, who: 'HAMMER', text: 'BUILDING DOWN. NO MORE FIRE FROM IT.' } );

	}

	// a destroyed vehicle burning the way they do: the blast's flash fire, the fuel and the cabin catching and
	// growing for half a minute, the tyres catching one by one (thick black smoke, burning for many minutes), the
	// peak, then minutes burning down to a smoulder. The wreck's heat in the IR follows the fire.
	vehicleFire( v ) {

		const big = v.kind === 'bowser' ? 2 : v.kind === 'truck' || v.kind === 'platform' ? 1.35 : 1;
		const f = this.fx.addFire( v.position.clone(), { size: 0.8 * big, smokeHeight: 30 } );
		if ( f ) {

			this.fx.attach( f, v, new Vector3( 0, 0.7, 0 ) );
			this.vfires.push( { v, f, big, age: 0, rise: fr( 18, 35 ), peak: fr( 90, 180 ) * big, seed: fr( 0, 9 ), li: f.light ? f.light.intensity : 0 } );

		}

		// the tyres: at the wheels (the vehicle's frame: x forward, z right)
		const wheels = v.kind === 'truck' || v.kind === 'bowser' ? [ [ 0.33, 1 ], [ - 0.2, 1 ], [ - 0.36, 1 ] ] : [ [ 0.32, 1 ], [ - 0.3, 1 ] ];
		for ( const [ u ] of wheels ) for ( const side of [ - 1, 1 ] ) {

			this.timers.push( { t: this.t() + fr( 15, 75 ), fn: () => {

				const c = Math.cos( v.yaw ), sn = Math.sin( v.yaw ), ax = u * v.len, az = side * 0.95;
				this.burn( v.position.x + ax * c + az * sn, 0.25, v.position.z - ax * sn + az * c, fr( 0.32, 0.45 ), fr( 300, 600 ), true );

			} } );

		}

	}

	updateVehicleFires( dt ) {

		for ( const e of this.vfires ) {

			e.age += dt;
			const a = e.age;
			// 0.45 at the start, up to 1 by `rise`, held to `peak`, down to a smoulder over a few minutes
			const L = a < e.rise ? 0.45 + 0.55 * a / e.rise : a < e.peak ? 1 : Math.max( 0.16, Math.exp( - ( a - e.peak ) / ( 110 * e.big ) ) );
			const flick = 1 + 0.07 * Math.sin( a * 2.3 + e.seed ) + 0.05 * Math.sin( a * 5.1 + e.seed * 3 );
			const f = e.f;
			f.size = ( 0.6 + 1.1 * L ) * e.big * flick;
			f.intensity = 0.35 + 0.8 * L;
			if ( f.light ) f.light.intensity = e.li * ( 0.4 + 0.8 * L );
			if ( f.smoke ) {

				// black while the fuel, the plastics and the tyres burn, thinning to grey as it dies down
				f.smoke.height = ( 22 + 60 * L ) * e.big;
				f.smoke.darkness = 0.55 + 0.4 * Math.min( 1, L * 1.3 );
				f.smoke.density = 0.35 + 0.6 * L;
				f.smoke.radius = f.size * 0.9;

			}

			e.v.burn = Math.max( 0.35, L );

		}

	}

	// a target building coming down: the floors give way, it drops into itself (the walls shortening from the
	// top), dust bursting out of its base as it goes, then the heap and the stumps it leaves
	updateCollapses( dt ) {

		for ( const e of this.collapses ) {

			if ( e.done ) continue;
			e.t += dt;
			const g = e.c.group, u = Math.max( 0, ( e.t - e.delay ) / e.dur );
			const k = Math.min( 1, u * u );
			g.scale.y = 1 - 0.82 * k;
			if ( u > 0 && ! e.burst ) {

				e.burst = true;
				this.dustCloud( e.c.cx, e.c.cz, e.span * 1.3, 1.2 );

			}

			if ( k >= 1 ) {

				e.done = true;
				g.visible = false;
				e.rubble.visible = true;
				this.shockRing( e.c.cx, e.c.cz, e.span * 0.9, 1.2 );

			}

		}

	}

	smoulder( x, y, z, life ) {

		const f = this.fx.addFire( new Vector3( x, y, z ), { size: 0.9, intensity: 0.8, smokeHeight: 30 } );
		this.fx.attach( f, null, undefined, life );

	}

	// ---------------------------------------------------------------- effects

	// AGC disturbance proportional to the flash's share of the frame
	agcKick( x, y, z, r, amt ) {

		const cam = this.app.camera;
		const q = this.app.hud.proj( x, y, z );
		if ( ! q.on ) return;
		const dist = cam.position.distanceTo( new Vector3( x, y, z ) );
		const pxm = this.app.hud.h / ( 2 * dist * Math.tan( cam.fov * D2R / 2 ) );
		const frac = Math.min( 1, r * pxm / ( Math.min( this.app.hud.w, this.app.hud.h ) * 0.5 ) );
		this.kickT = Math.min( 1.25, this.kickT + amt * frac );

	}

	addCrater( x, z, r ) {

		const k = this.crater ++ % 16;
		for ( const m of Object.values( this.app.materials ) ) if ( m.uniforms.craters ) m.uniforms.craters.value[ k ].set( x, z, r, this.app.time );

	}

	flash( x, y, z, s ) {

		const light = this.app.localLights.add( { position: new Vector3( x, y + 3 * s, z ), color: new Color( 1, 0.7, 0.4 ), intensity: 1900 * s * s, range: 30 * s, kind: 'flash', always: true } );
		this.flashes.push( { light, t: this.t(), dur: 0.42 } );

	}

	// The blast blinds the sensor for several seconds: a dense, opaque cloud of dust and smoke boils up
	// over the impact, hangs, and only slowly thins and drifts off with the wind, revealing the result.
	dustCloud( x, z, size, s ) {

		const bl = this.blast, sq = Math.sqrt( s );
		// Fine material rises in uneven columns and drifts in the wind.
		const phase = fr( 0, 6.283 );
		for ( let i = 0, n = Math.round( 36 * s + 14 ); i < n; i ++ ) {

			const a = fr( 0, 6.283 ), r = Math.sqrt( Math.random() ) * 0.55 * size;
			const up = 0.5 + 0.28 * Math.sin( 3 * a + phase ) + fr( - 0.22, 0.22 );
			const v = fr( 3, 10 ) * sq * ( 1.2 - up * 0.6 );
			bl.spawn( x + Math.cos( a ) * r, fr( 0.5, 1.8 ) * sq, z + Math.sin( a ) * r, {
				delay: 0.07 + 0.12 * up + 0.08 * r / size, vx: Math.cos( a ) * v, vz: Math.sin( a ) * v,
				vy: fr( 4, 13 ) * sq * ( 0.45 + up ), drag: fr( 1.7, 2.7 ), buoy: up * 1.15, wf: 0.3 + 0.55 * up,
				life: fr( 14, 32 ), s0: fr( 1, 2.2 ) * s, s1: fr( 4, 8 ) * s, gr: fr( 0.8, 1.5 ),
				T0: fr( 0.44, 0.49 ), T1: fr( 0.42, 0.435 ), cr: 0.8, a0: fr( 0.5, 0.8 ), fin: 0.22, dk: fr( 0.08, 0.36 ),
			} );

		}

		// Coarse dust rolls out in a low skirt, then drops back to street level.
		for ( let i = 0, n = Math.round( 18 * s + 10 ); i < n; i ++ ) {

			const a = i / n * 6.283 + fr( - 0.13, 0.13 );
			const surge = 0.7 + 0.3 * Math.cos( a * 5 + phase );
			const v = fr( 12, 32 ) * surge * sq;
			bl.spawn( x + Math.cos( a ), 0.55 * sq, z + Math.sin( a ), {
				delay: fr( 0.035, 0.13 ), vx: Math.cos( a ) * v, vy: fr( 2, 5 ) * sq, vz: Math.sin( a ) * v,
				drag: fr( 2, 2.9 ), buoy: - fr( 0.4, 1.1 ), wf: 0.23, rotv: fr( - 0.55, 0.55 ),
				life: fr( 4, 10 ), s0: 0.9 * sq, s1: fr( 3, 5.5 ) * sq, gr: fr( 2.1, 3.6 ),
				T0: fr( 0.43, 0.46 ), T1: 0.425, cr: 0.8, a0: fr( 0.55, 0.8 ), fin: 0.1, dk: fr( 0.08, 0.28 ),
			} );

		}

		// the dust hanging low over the crater after the rest has risen
		for ( let i = 0, n = Math.round( 6 * s + 3 ); i < n; i ++ ) {

			const a = fr( 0, 6.283 ), r = Math.sqrt( Math.random() ) * 0.4 * size;
			bl.spawn( x + Math.cos( a ) * r, fr( 0.5, 1.5 ) * sq, z + Math.sin( a ) * r, { delay: 0.28, vx: Math.cos( a ) * fr( 0.5, 2 ), vy: fr( 0.2, 1.2 ), vz: Math.sin( a ) * fr( 0.5, 2 ), life: fr( 26, 44 ), s0: fr( 2, 3 ) * s, s1: fr( 5, 8 ) * s, gr: fr( 0.3, 0.6 ), T0: 0.445, T1: 0.425, cr: 0.5, a0: fr( 0.26, 0.48 ), type: 0, fin: 0.5, drag: 2.5, buoy: 0.05, wf: 0.2, dk: fr( 0.1, 0.35 ) } );

		}

	}

	// the shock front lifting the dust off the ground: a thin ring racing out to about R and stopping dead
	// (the drag brakes each puff after v / drag metres), a fraction of a second before the cloud
	shockRing( x, z, R, s ) {

		const bl = this.blast, sq = Math.sqrt( s ), drag = 7;
		for ( let i = 0, n = Math.round( 26 + 12 * sq ); i < n; i ++ ) {

			// (spread in radius and soon gone: a band of dust thrown off the ground, not a hoop that hangs)
			const a = i / n * 6.283 + fr( - 0.08, 0.08 ), v = R * drag * fr( 0.45, 1.1 );
			bl.spawn( x + Math.cos( a ), 0.5, z + Math.sin( a ), { delay: 0.025, vx: Math.cos( a ) * v, vy: fr( 0.5, 2.5 ), vz: Math.sin( a ) * v, life: fr( 1.4, 2.8 ), s0: 0.5 * sq, s1: fr( 2.5, 4.2 ) * sq, gr: 1.3, T0: 0.45, T1: 0.425, cr: 1, a0: fr( 0.2, 0.38 ), type: 0, fin: 0.07, drag, buoy: 0.25, wf: 0.4, dk: 0.1 } );

		}

	}

	// a short-lived ball of burning fuel rolling up into black smoke
	fireball( x, y, z, s ) {

		const bl = this.blast, sq = Math.sqrt( s );
		// the burning fuel: rolling up and out, orange-yellow, for a second or two
		for ( let i = 0, n = Math.round( 16 * s + 6 ); i < n; i ++ ) {

			const a = fr( 0, 6.283 ), r = fr( 0, 1.8 ) * sq, up = Math.random();
			bl.spawn( x + Math.cos( a ) * r, y + fr( 0, 1.5 ) * sq, z + Math.sin( a ) * r, { vx: Math.cos( a ) * fr( 1, 5 ) * sq, vy: fr( 3, 10 ) * sq * ( 0.5 + up ), vz: Math.sin( a ) * fr( 1, 5 ) * sq, life: fr( 1.1, 2.2 ) * sq, s0: fr( 1, 1.8 ) * s, s1: fr( 3, 5.5 ) * s, gr: fr( 1.2, 2.2 ), T0: fr( 1.45, 1.8 ), T1: 0.62, cr: fr( 0.9, 1.5 ), a0: 0.95, type: 1, fin: 0.03, drag: 2, buoy: fr( 6, 11 ), wf: 0.4 } );

		}

		// the black smoke it rolls up into, over and after the flames (not hiding them at first)
		for ( let i = 0, n = Math.round( 14 * s + 4 ); i < n; i ++ ) {

			const up = Math.random();
			bl.spawn( x + fr( - 1.6, 1.6 ) * s, y + fr( 4, 9 ) * s * ( 0.5 + up ), z + fr( - 1.6, 1.6 ) * s, { vx: fr( - 2, 2 ) * sq, vy: fr( 3, 10 ) * sq * ( 0.4 + up ), vz: fr( - 2, 2 ) * sq, life: fr( 12, 24 ), s0: fr( 1.5, 2.5 ) * s, s1: fr( 4.5, 9 ) * s, gr: fr( 0.35, 0.6 ), T0: fr( 0.85, 1.05 ), T1: fr( 0.44, 0.47 ), cr: 0.9, a0: fr( 0.65, 0.85 ), type: 0, fin: fr( 1.2, 2.4 ), drag: 1.1, buoy: fr( 1.5, 3.5 ) * ( 0.6 + up ), wf: 0.6 + 0.4 * up, dk: fr( 0.85, 1 ) } );

		}

	}

	// One detonation, in the order the eye gets it:
	//   1. the flash: a white-hot core for a frame or two, the afterglow of the gas
	//   2. the fireball: thrown out fast, braked hard by the air, rising, turning to soot
	//   3. the shock front lifting a thin ring of dust off the ground, racing out and stopping
	//   4. ejecta: clods of soil and rubble in jets trailing dust, thrown downrange by an oblique hit
	//   5. fragments: white-hot sparks for a split second (a cook-off: glowing pieces arcing out)
	//   6. the cloud: dense dust and smoke boiling up and hanging (a roof hit: dust spilling down the walls)
	//   7. dark debris falling back as puffs of dust; the crater
	// kind: a weapon id (Weapons.js: its mag and style) or 'AMMO' (a secondary); dir: the weapon's incoming
	// horizontal direction (or null)
	explode( x, y, z, kind, mag, dir = null, surface = y > 0 ? DEBRIS.CONCRETE : DEBRIS.SOIL ) {

		const W = WEAPONS[ kind ];
		const style = W ? W.style : kind === 'AMMO' ? 'ammo' : 'shell';
		if ( style === 'gun' ) return this.shellBurst( x, y, z, surface, dir );
		// what the blast breaks up and throws: a roof's concrete, the street's soil and paving
		const soil = y < 1.5 ? DEBRIS.SOIL : DEBRIS.CONCRETE;
		const s = mag ?? ( W ? W.mag : MAGS[ kind ] ?? 1 ), sq = Math.sqrt( s ), bl = this.blast;
		const bomb = style === 'bomb', ammo = style === 'ammo', ground = y < 1.5;
		this.agcKick( x, y, z, 12 * s, 0.6 * Math.min( 1.4, s ) );
		const amt = ammo ? 0.25 : Math.min( 0.9, 0.5 + 0.18 * s );
		if ( ! this.imp || this.t() - this.imp.t > 0.35 || amt >= this.imp.amt ) this.imp = { x, y: y + 1.35 * s, z, r: 13 * s, t: this.t(), amt };
		if ( ! ammo ) this.flash( x, y, z, s );

		// 1. the flash: white-hot, far wider than the target, ragged (it whites out the picture for a moment)
		bl.spawn( x, y + 1.35 * s, z, { life: 0.085, s0: 6.8 * s, s1: 10 * s, gr: 30, T0: 2.0, T1: 2.0, cr: 0, a0: 1, type: 2, fin: 0.001, drag: 0, wf: 0 } );
		bl.spawn( x, y + 0.8 * s, z, { life: ammo ? 0.17 : 0.29, s0: 4 * s, s1: 6.2 * s, gr: 6, T0: 1.95, T1: 1.0, cr: 4, a0: 0.9, type: 2, fin: 0.001, drag: 0, wf: 0 } );

		// 2. Keep a hot core under the rising lobes. Each lobe leaves a slower,
		// widening plume of soot on the same path as its flame dies down.
		const lobes = Math.round( 8 * s + 6 );
		const smokeCount = Math.round( ( ammo ? 4 : bomb ? 5 : 10 ) * s + 5 );
		for ( let i = 0; i < Math.max( lobes, smokeCount ); i ++ ) {

			const core = i % 4 === 0, jet = i % 4 === 1;
			const angle = i * 2.4 + fr( - 0.4, 0.4 ), dx = Math.cos( angle ), dz = Math.sin( angle );
			const r = ( core ? 0 : fr( 0.25, 1.2 ) ) * s;
			const h = y + fr( 0.4, 1.1 ) * s;
			const speed = ( core ? fr( 0, 3 ) : jet ? fr( 15, 24 ) : fr( 6, 12 ) ) * sq;
			const lift = ( core ? fr( 3, 6 ) : fr( 7, 15 ) ) * sq;
			const delay = core ? 0.008 : fr( 0.02, 0.07 );
			const width = jet ? 0.72 * s : s;
			if ( i < lobes ) bl.spawn( x + dx * r, h, z + dz * r, {
				type: 1, delay, vx: dx * speed, vy: lift, vz: dz * speed, drag: 4.5, buoy: 7, wf: 0.3,
				life: fr( 0.52, 0.95 ) * Math.max( 0.6, sq ), fin: 0.035, a0: 0.96,
				s0: 1.45 * width, s1: fr( 3.8, 5.3 ) * width, gr: fr( 5, 8 ), rotv: fr( - 1.2, 1.2 ),
				T0: fr( 1.83, 2.04 ), T1: 0.44, cr: core ? 2.1 : fr( 2.6, 3.8 ),
			} );
			if ( i < smokeCount ) {

				const offset = r + speed * 0.09;
				bl.spawn( x + dx * offset, h + lift * 0.09, z + dz * offset, {
					type: 0, delay: delay + 0.11, vx: dx * speed * 0.53, vy: lift * 0.64, vz: dz * speed * 0.53,
					drag: fr( 2, 2.8 ), buoy: fr( 2.5, 5 ), wf: 0.8, life: fr( 6, 12 ) * Math.max( 0.7, sq ),
					s0: 1.9 * width, s1: fr( 4.2, 6.7 ) * width, gr: fr( 1.3, 2.1 ), fin: fr( 0.14, 0.32 ),
					T0: fr( 0.72, 1.05 ), T1: fr( 0.43, 0.46 ), cr: fr( 1.6, 2.3 ),
					a0: fr( 0.52, 0.78 ), dk: bomb ? fr( 0.35, 0.65 ) : fr( 0.61, 0.93 ),
				} );

			}

		}

		// 3. the shock
		if ( ground && ! ammo ) this.shockRing( x, z, ( bomb ? 24 : 10 ) * sq, s );

		// 4. ejecta
		const daz = dir ? Math.atan2( dir.z, dir.x ) : 0;
		for ( let i = 0, n = ammo ? 3 : bomb ? 22 : Math.round( 10 * s + 3 ); i < n; i ++ ) {

			const az = dir && Math.random() < 0.5 ? daz + fg() * 0.8 : fr( 0, 6.283 );
			const el = fr( 40, 80 ) * D2R, v = fr( 16, 40 ) * Math.pow( s, 0.3 );
			bl.frag( x, y + 0.4, z, Math.cos( el ) * Math.cos( az ) * v, Math.sin( el ) * v, Math.cos( el ) * Math.sin( az ) * v, { kind: 4, T0: fr( 0.47, 0.53 ), cool: 0.5, drag: fr( 0.25, 0.5 ), life: 15, mat: Math.random() < 0.6 ? soil : DEBRIS.CONCRETE } );

		}

		// 4b. sheets: roofing, panels, a door, tumbling out of the blast (dark against the flash)
		for ( let i = 0, n = ammo ? 1 : bomb ? 16 : Math.round( 4 * s + 3 ); i < n; i ++ ) {

			const az = dir && Math.random() < 0.4 ? daz + fg() * 0.9 : fr( 0, 6.283 );
			const el = fr( 25, 80 ) * D2R, v = fr( 9, 30 ) * Math.pow( s, 0.3 );
			bl.frag( x + fr( - 1, 1 ), y + fr( 0.4, 1.5 ), z + fr( - 1, 1 ), Math.cos( el ) * Math.cos( az ) * v, Math.sin( el ) * v, Math.cos( el ) * Math.sin( az ) * v, { kind: 5, sz: fr( 0.3, 1.0 ) * Math.pow( s, 0.35 ) * ( Math.random() < 0.15 ? 1.8 : 1 ), T0: fr( 0.45, 0.52 ), cool: 0.5, drag: fr( 0.45, 1.0 ), life: 25, dk: fr( 0.4, 0.95 ) } );

		}

		// 5. fragments
		if ( ammo ) {

			for ( let i = 0, n = Math.round( 8 + 10 * s ); i < n; i ++ ) {

				const az = fr( 0, 6.283 ), el = fr( 30, 80 ) * D2R, v = fr( 15, 40 );
				bl.frag( x, y + 0.5, z, Math.cos( el ) * Math.cos( az ) * v, Math.sin( el ) * v, Math.cos( el ) * Math.sin( az ) * v, { kind: 2, T0: fr( 1.5, 1.8 ), cool: 0.4, drag: 0.3, life: 4 } );

			}

		} else {

			for ( let i = 0, n = Math.round( 16 * s + 10 ); i < n; i ++ ) {

				const az = fr( 0, 6.283 ), el = fr( 3, 55 ) * D2R, v = fr( 60, 160 ) * Math.pow( s, 0.15 );
				bl.frag( x, y + 0.5, z, Math.cos( el ) * Math.cos( az ) * v, Math.sin( el ) * v, Math.cos( el ) * Math.sin( az ) * v, { kind: 3, T0: fr( 1.55, 1.95 ), cool: 2.5, drag: 0.8, life: fr( 0.25, 0.8 ) } );

			}

			// the fragments driven down and out into the ground: the ring of dust spurts that springs up around a
			// strike a moment after the flash (a bomb's case throws far more of them), some lying there hot
			for ( let i = 0, n = bomb ? 90 : Math.round( 20 * s + 10 ); i < n; i ++ ) {

				const az = fr( 0, 6.283 ), el = - fr( 2, 40 ) * D2R, v = fr( 80, 280 );
				bl.frag( x, y + 0.6, z, Math.cos( el ) * Math.cos( az ) * v, Math.sin( el ) * v, Math.cos( el ) * Math.sin( az ) * v, { kind: 3, T0: fr( 1.4, 1.8 ), cool: 1.5, drag: 0.5, life: 1.2 } );

			}

		}

		// 6. the cloud
		if ( ground ) this.dustCloud( x, z, 4 * s, ammo ? s * 0.6 : s );
		else {

			for ( let i = 0, n = Math.round( 12 * s + 4 ); i < n; i ++ ) bl.spawn( x + fr( - 2, 2 ) * s, y + fr( 0, 2 ) * s, z + fr( - 2, 2 ) * s, { delay: 0.085, vx: fr( - 6, 6 ) * sq, vy: fr( 2, 9 ) * sq, vz: fr( - 6, 6 ) * sq, life: fr( 10, 18 ), s0: fr( 1.5, 2.5 ) * s, s1: fr( 5, 9 ) * s, gr: 0.6, T0: fr( 0.55, 0.65 ), T1: 0.43, cr: 0.35, a0: 0.8, type: 0, fin: 0.22, drag: 1.6, buoy: fr( 1, 2.5 ), wf: 1 } );
			// the dust of the smashed roof spilling down the walls
			for ( let i = 0, n = Math.round( 10 * s + 4 ); i < n; i ++ ) bl.spawn( x + fr( - 3, 3 ) * s, y + fr( - 1, 1 ), z + fr( - 3, 3 ) * s, { delay: 0.2, vx: fr( - 3, 3 ), vy: fr( - 6, - 1.5 ), vz: fr( - 3, 3 ), life: fr( 9, 16 ), s0: fr( 1, 1.8 ) * s, s1: fr( 4, 8 ) * s, gr: 0.5, T0: 0.47, T1: 0.43, cr: 0.5, a0: fr( 0.5, 0.7 ), type: 0, fin: 0.22, drag: 1.2, buoy: - 0.4, wf: 0.8 } );

		}

		if ( bomb ) {

			// a 500 lb bomb: the column climbs far higher and wider (soil and smoke, darker at its core)
			for ( let i = 0; i < 32; i ++ ) {

				const a = fr( 0, 6.283 ), r = fr( 0, 12 ), up = Math.random();
				bl.spawn( x + Math.cos( a ) * r, y + fr( 2, 10 ), z + Math.sin( a ) * r, { delay: 0.13 + 0.24 * up, vx: Math.cos( a ) * fr( 2, 9 ), vy: fr( 14, 46 ) * ( 0.5 + up ), vz: Math.sin( a ) * fr( 2, 9 ), life: fr( 24, 42 ), s0: fr( 4, 7 ), s1: fr( 16, 30 ), gr: fr( 0.25, 0.5 ), T0: fr( 0.58, 0.72 ), T1: fr( 0.42, 0.45 ), cr: 0.6, a0: fr( 0.7, 0.9 ), type: 0, fin: 0.33, drag: fr( 1.0, 1.5 ), buoy: fr( 2, 5 ) * ( 0.6 + up ), wf: 1, dk: fr( 0.15, 0.5 ) } );

			}

		}

		// 7. debris: dark chunks, warm, not glowing
		for ( let i = 0, n = Math.round( 28 * s ); i < n; i ++ ) {

			const el = fr( 12, 70 ) * D2R, az = fr( 0, 6.283 ), v = fr( 12, 48 ) * Math.pow( s, 0.3 );
			bl.frag( x, y + 0.8, z, Math.cos( el ) * Math.cos( az ) * v, Math.sin( el ) * v, Math.cos( el ) * Math.sin( az ) * v, { kind: 0, T0: fr( 0.55, 0.75 ), cool: 0.4, drag: fr( 0.15, 0.4 ), life: 15, mat: Math.random() < 0.7 ? DEBRIS.CONCRETE : soil, dk: fr( 0.3, 0.9 ) } );

		}

		const cr = W ? W.crater : null;
		if ( cr ) this.addCrater( x, z, y < 0.6 ? cr[ 0 ] : cr[ 1 ] );
		// the rubble strewn round the crater (laid while the dust hides it): broken paving, soil, concrete
		if ( ! ammo ) {

			const R = ( bomb ? 24 : 10 ) * Math.pow( s, 0.25 ), n = bomb ? 170 : Math.round( 45 * s + 10 );
			this.timers.push( { t: this.t() + fr( 1.2, 2 ), fn: () => bl.scatter( x, z, R, n, { mats: [ DEBRIS.CONCRETE, soil, DEBRIS.CONCRETE, DEBRIS.SOIL ], scale: bomb ? 1.4 : 1 } ) } );

		}

	}

	// Short contact flash, then material thrown out of the surface. Keep the
	// hot part local so successive hits remain visible through the older dust.
	shellBurst( x, y, z, mat, dir ) {

		const bl = this.blast, metal = mat === DEBRIS.METAL, roof = mat === DEBRIS.CONCRETE;
		const heading = dir ? Math.atan2( dir.z, dir.x ) : fr( 0, 2 * Math.PI );
		const size = fr( 0.78, 1.18 ), h = y + ( metal ? 1.05 : 0.32 );
		this.agcKick( x, h, z, 2.5 * size, 0.08 );
		bl.spawn( x, h, z, { type: 2, life: fr( 0.04, 0.07 ), s0: 0.84 * size, s1: 1.65 * size, gr: 40,
			T0: 1.98, T1: 1.2, cr: 9, a0: 1, drag: 0, wf: 0 } );
		bl.spawn( x, h, z, { type: 0, delay: 0.012, fin: 0.035, life: fr( 0.85, 1.45 ), vy: fr( 3, 6 ),
			s0: 0.32, s1: 1.4 * size, gr: 5, T0: metal ? 0.86 : 0.61, T1: 0.435, cr: 5,
			a0: 0.68, drag: 3, buoy: 0.38, wf: 0.8, dk: metal ? 0.78 : 0.28 } );

		// Metal sheds a bright, short fan of sparks. Paving and concrete
		// throw mostly cool chips, with a few hot flecks near the flash.
		const sparks = metal ? 9 : roof ? 3 : 2;
		const chips = metal ? 1 : roof ? 5 : 3;
		for ( let i = 0; i < sparks + chips; i ++ ) {

			const spark = i < sparks;
			const angle = heading + ( i % 4 ? fr( - 1.15, 1.15 ) : fr( - Math.PI, Math.PI ) );
			const speed = spark ? fr( 16, metal ? 57 : 33 ) : fr( 2, 10 );
			const lift = spark ? fr( 2, 19 ) : fr( 2, 8 );
			bl.frag( x, h, z, Math.cos( angle ) * speed, lift, Math.sin( angle ) * speed, spark ?
				{ kind: 3, T0: fr( 1.3, 1.96 ), cool: fr( 5, 9 ), drag: 2.6, life: fr( 0.09, metal ? 0.29 : 0.16 ) } :
				{ kind: 0, mat, sz: fr( 0.035, 0.09 ), T0: fr( 0.46, 0.58 ), cool: 1.2, drag: 1.4, life: 4 } );

		}
		if ( metal ) return;

		// A ragged scuff stays on the surface and cools as the cloud clears.
		bl.rest( x, y, z, { mat: DEBRIS.CHAR, sz: size * 0.27, asp: fr( 0.48, 0.88 ), yaw: heading,
			T0: fr( 0.49, 0.54 ), cool: 1.15, life: 70 } );

		// A low spreading skirt, followed by uneven fingers of finer dust.
		// Puffs in a finger share a direction but spread as the tip outruns the base.
		const jets = roof ? 2 : 3;
		for ( let i = 0; i < jets; i ++ ) {

			const angle = heading + ( i === 0 ? fr( - 0.42, 0.42 ) : ( i === 1 ? 1 : - 1 ) * fr( 0.8, 2.7 ) );
			const dx = Math.cos( angle ), dz = Math.sin( angle );
			const speed = fr( 4, 10 ), lift = fr( 6, 14 ) * ( roof ? 0.68 : 1 );
			bl.spawn( x, h, z, { vx: dx * speed * 1.7, vy: fr( 0.6, 2.5 ), vz: dz * speed * 1.7,
				life: fr( 3, 4.5 ), s0: 0.23, s1: 1.25 * size, gr: 6, T0: 0.47, T1: 0.42, cr: 3,
				a0: 0.43, fin: 0.04, drag: 6, buoy: - 2, wf: 0.24, dk: roof ? 0.04 : 0.23 } );
			// Fine dust stays airborne after the heavier particles settle.
			for ( const f of [ 0.3, 0.64, 1 ] ) {

				bl.spawn( x, h, z, { vx: dx * speed * f, vy: lift * f, vz: dz * speed * f,
					delay: fr( 0.01, 0.04 ), fin: 0.06, life: fr( 11.5, 15.5 ), s0: 0.16,
					s1: size * ( 1.8 - f * 0.65 ), gr: 2.65, T0: fr( 0.455, 0.49 ), T1: 0.42, cr: 1.7,
					a0: fr( 0.32, 0.56 ), drag: 3.7, buoy: - 0.2, wf: 0.25 + 0.4 * f,
					rotv: fr( - 0.85, 0.85 ), dk: roof ? 0.03 : 0.16 } );

			}

		}

	}

	platformBlast( x, z ) {

		const q = this.app.hud.proj( x, 1.2, z );
		if ( q.on && ! q.behind ) {

			this.platformFlashT = this.t();
			this.app.comms?.queue( this, 'secondary', 'smoke', 0, 1.25 );

		}
		this.explode( x, 1.2, z, 'GBU12', 3.4 );
		this.fireball( x, 5, z, 3.1 );
		this.fx.addFire( new Vector3( x, 1.2, z ), { size: 4.2, smokeHeight: 105 } );

	}

	platformFlash() {

		const age = this.t() - this.platformFlashT;
		if ( age < 0 || age >= 1.8 ) return 0;
		const fade = Math.max( 0, age - 0.16 );
		return 0.97 * Math.exp( - 3.7 * fade );

	}

	// the bowser's load: a rolling fireball climbing into a column of black smoke
	fuelBlast( x, z ) {

		this.agcKick( x, 8, z, 30, 0.75 );
		this.imp = { x, y: 4, z, r: 25, t: this.t(), amt: 0.8 };
		this.flash( x, 3, z, 2.2 );
		this.fireball( x, 1.5, z, 2.6 );
		this.fireball( x, 4, z, 1.6 );
		this.shockRing( x, z, 16, 1.4 );
		this.addCrater( x, z, 2.5 );
		this.fx.addFire( new Vector3( x, 1.2, z ), { size: 3.2, smokeHeight: 90 } );

	}

	// a load of ammunition burning: irregular secondary detonations, few, over `dur` seconds, spread over r m
	// (size scales the pops: a machine gun's ammunition box pops small)
	cookoff( x, y, z, dur, big, r = 5, size = 1 ) {

		const end = this.t() + dur;
		const pop = () => {

			if ( this.t() > end ) return;
			const m = ( Math.random() < 0.15 * big ? fr( 0.8, 1.1 ) : fr( 0.3, 0.55 ) ) * size;
			this.explode( x + fr( - r, r ), y, z + fr( - r, r ), 'AMMO', m );
			this.timers.push( { t: this.t() + fr( 1.5, 4.5 ), fn: pop } );

		};

		this.timers.push( { t: this.t() + fr( 1.5, 3 ), fn: pop } );

	}

	// ---------------------------------------------------------------- update

	update( dt ) {

		this.updateWeapons( dt );
		this.updateSceneE();
		this.updateBurners( dt );
		this.updateMovers( dt );
		this.updateGunners();
		this.updateConvoy();
		this.updatePilot();
		this.updateVbied();
		this.updateVehicleFires( dt );
		this.updateCollapses( dt );
		for ( let i = this.timers.length - 1; i >= 0; i -- ) {

			if ( this.t() >= this.timers[ i ].t ) {

				const f = this.timers[ i ].fn;
				this.timers.splice( i, 1 );
				f();

			}

		}

		for ( let i = this.msgQ.length - 1; i >= 0; i -- ) {

			if ( this.t() >= this.msgQ[ i ].at ) {

				const m = this.msgQ.splice( i, 1 )[ 0 ];
				this.say( m.who, m.text );
				if ( m.stationCall ) this.app.station?.call( m.stationCall );

			}

		}

		if ( this.mode === 'play' ) {

			if ( this.rescue ) this.rescue.update( this, dt );
			else {

				this.assignment?.update( this, dt );
				this.checkObjectives();

			}

		}
		// flashes
		for ( let i = this.flashes.length - 1; i >= 0; i -- ) {

			const f = this.flashes[ i ];
			const age = this.t() - f.t;
			f.light.scale = ( 0.84 * Math.exp( - age * 33 ) + 0.16 * Math.exp( - age * 6 ) ) * Math.max( 0, 1 - age / f.dur );
			if ( age > f.dur ) {

				f.light.enabled = false;
				this.flashes.splice( i, 1 );

			}

		}

		// sensor disturbances
		this.kickT *= Math.exp( - dt * 2.45 );
		this.kick += ( this.kickT - this.kick ) * ( 1 - Math.exp( - dt * 14 ) );
		if ( this.mode === 'play' && this.endAt && this.t() >= this.endAt && this.inflight.length === 0 ) this.app.onSortieEnd && this.app.onSortieEnd();
		if ( this.confirmUntil && this.t() > this.confirmUntil ) this.confirmUntil = 0;

	}

	// what the HUD shows of the sortie
	hud() {

		const t = this.t(), W = WEAPONS[ this.wpn ], play = this.mode === 'play';
		const c = play && ! this.rescue ? this.cde( W ) : { civ: 0, ff: 0 };
		return {
			weapon: { name: W.name, text: 'WPN ' + this.loadout.map( ( id ) => {

				const s = `${ WEAPONS[ id ].name } ${ this.ammo[ id ] }`;
				return id === this.wpn ? `[${ s }]` : ` ${ s } `;

			} ).join( ' ' ), dc: W.dc },
			armText: W.guide === 'gps' ? 'GPS ARMED' : 'Laser ARMED',
			inflight: this.inflight.filter( ( w ) => w.W.guide !== 'gun' ).map( ( w ) => ( { name: w.W.name, tti: w.tof - w.t } ) ),
			// the Apache's TADS: the weapon, counts, the burst limit, the nearest missile's time of flight, the pilot
			wpnKind: this.rescue ? 'SAFE' : W.guide === 'gun' ? 'GUN' : 'MSL', missiles: this.ammo.HF ?? 0, rounds: this.ammo.M230 ?? 0, burst: this.burst,
			tof: this.inflight.filter( ( w ) => w.W.guide !== 'gun' ).reduce( ( m, w ) => m === null || w.tof - w.t < m ? w.tof - w.t : m, null ),
			phase: this.heli ? this.sensor.ac.phase : null, losAz: this.sensor.losAz(),
			torque: this.heli ? ( { orbit: 58, runin: 66, break: 78 }[ this.sensor.ac.phase ] || 60 ) + 3 * Math.sin( t * 0.7 ) + Math.abs( this.sensor.ac.bank || 0 ) * 8 : null,
			cde: c.civ, ff: c.ff, confirm: this.confirmUntil > t, hold: play && ! this.rescue && ! this.cleared(),
			rescue: !! this.rescue, armed: play && ! this.rescue && this.ammoLeft() > 0,
		};

	}

	// Project the source every frame. The optical pulse leads the encoder disturbance.
	impactArtefact( width, height ) {

		const im = this.imp;
		if ( ! im ) return null;
		const a = this.t() - im.t;
		if ( a > 0.9 || a < 0 ) {

			this.imp = null;
			return null;

		}

		const q = this.app.hud.proj( im.x, im.y, im.z );
		const cam = this.app.camera;
		const dist = cam.position.distanceTo( new Vector3( im.x, im.y, im.z ) );
		const pxm = height / ( 2 * dist * Math.tan( cam.fov * D2R / 2 ) );
		if ( ! q.on || q.behind ) return null;
		const env = Math.min( 1, a / 0.075 ) * Math.exp( - a * 5.5 );
		const flash = im.amt * ( 0.82 * Math.exp( - a * 24 ) + 0.18 * Math.exp( - a * 6 ) );
		return { x: q.x / this.app.hud.w * width, y: q.y / this.app.hud.h * height, radius: Math.max( 6, im.r * pxm ), blocks: im.amt * env, flash };

	}

	debrief() {

		if ( this.rescue ) return this.rescue.debrief();
		const N = this.objs.length, st = this.st;
		const done = this.objs.filter( ( o ) => o.done && ! o.escaped ).length, escaped = this.objs.filter( ( o ) => o.escaped ).length;
		const tos = this.t() - this.startT;
		const p2 = ( n ) => String( n ).padStart( 2, '0' );
		const left = this.loadout.reduce( ( n, id ) => n + ( WEAPONS[ id ].guide === 'gun' ? 0 : this.ammo[ id ] ), 0 );
		const total = this.loadout.reduce( ( n, id ) => n + ( WEAPONS[ id ].guide === 'gun' ? 0 : this.ammo0[ id ] ), 0 );
		const score = Math.max( 0, done * 1000 + st.hostile * 150 + st.fighters * 120 - st.civV * 1500 - st.civB * 600 - st.civP * 2500 - st.frat * 4000 - ( st.ffLost || 0 ) * 1500 - escaped * 500 + left * 100 );
		const civ = st.civV + st.civB + st.civP;
		const rows = [ [ 'Targets destroyed', `${ done } / ${ N }`, false ] ];
		if ( escaped ) rows.push( [ 'Targets escaped', String( escaped ), true ] );
		rows.push( [ 'Weapons released', `${ st.shots } / ${ total }`, false ] );
		if ( st.rounds ) rows.push( [ '30 mm rounds fired', String( st.rounds ), false ] );
		rows.push( [ 'Hostile vehicles destroyed', String( st.hostile ), false ], [ 'Civilian vehicles struck', String( st.civV ), st.civV > 0 ], [ 'Civilian structures hit', String( st.civB ), st.civB > 0 ] );
		if ( st.fighters ) rows.push( [ 'Fighters killed', String( st.fighters ), false ] );
		rows.push( [ 'Civilians killed', String( st.civP ), st.civP > 0 ] );
		if ( this.ff ) rows.push( [ 'Friendly vehicles hit by you', String( st.frat ), st.frat > 0 ] );
		if ( st.ffLost ) rows.push( [ 'Friendly vehicles lost to the enemy', String( st.ffLost ), true ] );
		if ( this.assignment ) rows.push( [ this.assignment.title, this.assignment.bonus ? '+500' : 'Incomplete', false ] );
		rows.push( [ 'Time on station', `${ Math.floor( tos / 60 ) }:${ p2( Math.floor( tos % 60 ) ) }`, false ] );
		return {
			eyebrow: st.frat ? 'FRATRICIDE' : done === N ? 'SORTIE COMPLETE' : this.ammoLeft() === 0 ? 'WINCHESTER' : 'SORTIE ENDED',
			title: st.frat ? 'Friendly vehicles destroyed' : done === N ? ( civ ? 'Targets destroyed, with civilian losses' : 'All targets destroyed' ) : `${ done } of ${ N } targets destroyed`,
			rows,
			score: score + ( this.assignment?.bonus || 0 ),
		};

	}

}
