import { Mesh, Vector3 } from '../engine/index.js';
import { StorageBuffer } from '../engine/gpu/Texture.js';
import { STREET } from '../city/City.js';
import { buildVehicleGeometry, VEHICLE_KINDS, PAINT } from '../world/VehicleModels.js';

// Vehicles and the street network they drive on.
//
// Network: the city's 64 m street grid (the outskirts) plus the core's main and side street (the grid
// lines through x = 0 and z = 0); grid streets that would cross the detailed core are left out. Vehicles
// drive on the right, follow the lane through each intersection on a quadratic curve (straight on,
// left or right), keep their distance to the vehicle ahead, and can be given a fixed route (a loop).
//
// Every vehicle has a slot in `state` (StorageBuffer, vec4 per vehicle, read by the vehicle material):
// x engine warmth (1 running .. 0 cold), y tyre warmth, z burning, w charred. The CPU eases them each
// frame: engines and tyres warm while driving and cool once parked, a wreck burns then cools.

export const MAX_VEHICLES = 96;
const G = 64; // grid spacing
const LANE = 2.3; // lane centre from the street centre line
const CURB = 4.1; // parked at the kerb
const TURN = 7.5; // curve start / end distance from the intersection

const key = ( i, j ) => i + ',' + j;

// Stagger adjacent junctions. Opposite approaches share a phase.
export function junctionSpeed( v, time, distance, cruise ) {

	const dx = v.to.x - v.from.x, dz = v.to.z - v.from.z;
	const offset = Math.abs( v.to.x * 0.7 + v.to.z * 0.23 ) + ( Math.abs( dx ) > Math.abs( dz ) ? 13 : 0 );
	const red = ( time + offset ) % 26 >= 12;
	if ( ! red || distance < -0.5 ) return cruise;
	return Math.min( cruise, Math.sqrt( Math.max( 0, 7 * distance ) ) );

}

export class Traffic {

	// graph: a street network { nodes: Map( id -> { x, z, out } ), width( a, b ) } (OsmCity); without
	// it the 64 m grid of the generic city
	constructor( { scene, material, half = 1100, rand, graph = null } ) {

		this.scene = scene;
		this.material = material;
		this.rand = rand;
		this.vehicles = [];
		this.elapsed = 0;
		this.state = material.vehicleState;
		this.stateData = new Float32Array( MAX_VEHICLES * 4 );
		this.n = Math.floor( half / G );
		this.graph = graph;
		this.nodes = new Map();
		if ( graph ) this.nodes = graph.nodes;
		else this.buildNetwork();

	}

	static createState() {

		return new StorageBuffer( { label: 'vehicleState', count: MAX_VEHICLES, type: 'vec4f' } );

	}

	// ---------------------------------------------------------------- network

	inCore( x0, x1, z0, z1 ) {

		const E = STREET.extent;
		return x1 > - E.x - 4 && x0 < E.x + 4 && z1 > - E.z - 4 && z0 < E.z + 4;

	}

	buildNetwork() {

		const n = this.n;
		for ( let i = - n; i <= n; i ++ ) for ( let j = - n; j <= n; j ++ ) this.nodes.set( key( i, j ), { i, j, x: i * G, z: j * G, out: [] } );
		const link = ( a, b ) => {

			a.out.push( b );
			b.out.push( a );

		};

		for ( let i = - n; i <= n; i ++ ) for ( let j = - n; j <= n; j ++ ) {

			const a = this.nodes.get( key( i, j ) );
			const bx = this.nodes.get( key( i + 1, j ) );
			if ( bx && ( j === 0 || ! this.inCore( a.x, bx.x, a.z - 5, a.z + 5 ) ) ) link( a, bx );
			const bz = this.nodes.get( key( i, j + 1 ) );
			if ( bz && ( i === 0 || ! this.inCore( a.x - 5, a.x + 5, a.z, bz.z ) ) ) link( a, bz );

		}

	}

	node( i, j ) {

		return this.nodes.get( key( i, j ) );

	}

	edgeLen( a, b ) {

		return Math.hypot( b.x - a.x, b.z - a.z );

	}

	// the right-hand lane's offset from the centre line of a street
	laneOf( a, b ) {

		return this.graph ? Math.min( LANE, this.graph.width( a, b ) / 4 ) : LANE;

	}

	// how far before / after a node the turn curve starts / ends (short edges: less)
	turnOf( a, b ) {

		return Math.min( TURN, this.edgeLen( a, b ) * 0.35 );

	}

	// lane point on edge a -> b at distance s from a, with lateral offset `lane` (right is +)
	lanePoint( a, b, s, lane, out = new Vector3() ) {

		const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot( dx, dz );
		const fx = dx / L, fz = dz / L;
		return out.set( a.x + fx * s - fz * lane, 0, a.z + fz * s + fx * lane );

	}

	// ---------------------------------------------------------------- vehicles

	// o: { kind, tint?, hostile, obj, burnt, (driving) from: node, to: node, s, cruise, route: [ nodes ] |
	//      (parked) x, z, yaw, engine }
	add( o ) {

		const vi = this.vehicles.length;
		if ( vi >= MAX_VEHICLES ) return null;
		const kind = o.kind;
		const tint = o.tint || PAINT[ kind ][ Math.floor( this.rand() * PAINT[ kind ].length ) ];
		const mesh = new Mesh( buildVehicleGeometry( kind, vi, { tint } ), this.material );
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.rotation.order = 'YXZ';
		mesh.name = 'vehicle-' + kind;
		this.scene.add( mesh );
		const v = {
			index: vi, kind, mesh, tint, position: mesh.position, len: VEHICLE_KINDS[ kind ].len,
			hostile: !! o.hostile, obj: o.obj || null, alive: true, disabled: false,
			speed: 0, cruise: o.cruise || 0, from: o.from || null, to: o.to || null, s: o.s || 0,
			curve: null, route: o.route || null, routeIndex: 0, parked: ! o.from, fleeT: 0, blockT: 0,
			engine: o.engine ?? ( o.from ? 1 : 0.1 ), tyre: o.from ? 0.8 : 0, burn: 0, char: 0, toss: null, yaw: o.yaw || 0,
		};
		if ( v.route ) v.routeIndex = Math.max( 0, v.route.indexOf( v.to ) );
		if ( v.parked ) {

			mesh.position.set( o.x, 0, o.z );
			mesh.rotation.y = o.yaw || 0;

		} else {

			v.speed = v.cruise;
			this.placeOnEdge( v );

		}

		this.vehicles.push( v );
		return v;

	}

	placeOnEdge( v ) {

		// pull: extra offset toward the kerb (a vehicle pulling over to stop)
		this.lanePoint( v.from, v.to, v.s, this.laneOf( v.from, v.to ) + ( v.pull || 0 ), v.position );
		v.yaw = Math.atan2( - ( v.to.z - v.from.z ), v.to.x - v.from.x );
		v.mesh.rotation.y = v.yaw;

	}

	// a random edge somewhere (for civilian traffic / parked cars), away from the given points
	randomEdge( minLen = 30, maxR = 1100 ) {

		if ( ! this._edges ) {

			this._edges = [];
			for ( const a of this.nodes.values() ) for ( const b of a.out ) if ( this.edgeLen( a, b ) >= minLen && Math.hypot( a.x, a.z ) < maxR ) this._edges.push( [ a, b ] );

		}

		return this._edges[ Math.floor( this.rand() * this._edges.length ) ];

	}

	spawnTraffic( count, kinds ) {

		for ( let k = 0; k < count; k ++ ) {

			const [ a, b ] = this.randomEdge();
			const L = this.edgeLen( a, b );
			const s = 8 + this.rand() * ( L - 16 );
			if ( this.vehicles.some( ( v ) => v.from === a && v.to === b && Math.abs( v.s - s ) < 14 ) ) continue;
			const car = this.add( { kind: kinds[ k % kinds.length ], from: a, to: b, s, cruise: 7 + this.rand() * 6 } );
			if ( car ) car.commuter = true;

		}

	}

	spawnParked( count, kinds ) {

		for ( let k = 0; k < count; k ++ ) {

			const [ a, b ] = this.randomEdge();
			const L = this.edgeLen( a, b );
			const s = 8 + this.rand() * ( L - 16 );
			const p = this.lanePoint( a, b, s, this.graph ? this.graph.width( a, b ) / 2 - 1.1 : CURB );
			const yaw = Math.atan2( - ( b.z - a.z ), b.x - a.x ) + ( this.rand() - 0.5 ) * 0.08;
			this.add( { kind: kinds[ k % kinds.length ], x: p.x, z: p.z, yaw, engine: this.rand() * 0.3 } );

		}

	}

	// next node after arriving at `at` from `prev`
	pickNext( v, prev, at ) {

		// a planned route: its next node; at its end the vehicle drives on freely
		if ( v.route ) {

			if ( v.routeIndex + 1 < v.route.length ) return v.route[ ++ v.routeIndex ];
			v.route = null;

		}

		let options = at.out.filter( ( n ) => n !== prev );
		// kept within a district (the convoy): no turns that lead out of it
		if ( v.leash ) {

			const inside = options.filter( ( n ) => Math.hypot( n.x - v.leash.x, n.z - v.leash.z ) < v.leash.r );
			if ( inside.length ) options = inside;
			else if ( Math.hypot( at.x - v.leash.x, at.z - v.leash.z ) > v.leash.r ) return prev;

		}

		if ( ! options.length ) return prev;
		if ( options.length === 1 ) return options[ 0 ];
		const dl = Math.hypot( at.x - prev.x, at.z - prev.z ) || 1;
		const dx = ( at.x - prev.x ) / dl, dz = ( at.z - prev.z ) / dl;
		// straight on: the option most in line
		let straight = null, best = 0.9;
		for ( const n of options ) {

			const l = Math.hypot( n.x - at.x, n.z - at.z ) || 1;
			const c = ( ( n.x - at.x ) * dx + ( n.z - at.z ) * dz ) / l;
			if ( c > best ) {

				best = c;
				straight = n;

			}

		}

		if ( straight && this.rand() < 0.6 ) return straight;
		return options[ Math.floor( this.rand() * options.length ) ];

	}

	// ---------------------------------------------------------------- update

	update( dt ) {

		this.elapsed += dt;
		for ( const v of this.vehicles ) {

			if ( v.toss ) this.updateToss( v, dt );
			else if ( v.roll > 0 ) this.rollOut( v, dt );
			else if ( v.alive && ! v.parked && ! v.disabled ) this.drive( v, dt );
			// thermal state
			const moving = v.speed > 0.5;
			v.engine += ( ( moving ? 1 : v.alive && ! v.parked ? 0.85 : 0 ) - v.engine ) * ( 1 - Math.exp( - dt / ( moving ? 40 : 900 ) ) );
			v.tyre += ( ( moving ? Math.min( 1, v.speed / 12 ) : 0 ) - v.tyre ) * ( 1 - Math.exp( - dt / ( moving ? 25 : 240 ) ) );
			if ( ! v.alive ) {

				v.burn = Math.max( 0.35, v.burn - dt / 120 );
				v.char = Math.min( 1, v.char + dt / 4 );

			}

			const o = v.index * 4;
			this.stateData[ o ] = v.engine;
			this.stateData[ o + 1 ] = v.tyre;
			this.stateData[ o + 2 ] = v.burn;
			this.stateData[ o + 3 ] = v.char;

		}

		this.state.write( this.stateData );

	}

	drive( v, dt ) {

		v.fleeT = Math.max( 0, v.fleeT - dt );
		let target = v.cruise * ( v.fleeT > 0 ? 1.7 : 1 );
		if ( v.commuter && ! v.curve && ! v.fleeT && v.to.out.length >= 3 ) {

			const distance = this.edgeLen( v.from, v.to ) - v.s - this.turnOf( v.from, v.to ) - v.len / 2 - 0.8;
			if ( distance < 30 ) {

				// Commit if a phase changes too late for a comfortable stop.
				if ( distance < v.speed ** 2 / 12 && v.speed > 2 ) v.committed = v.to;
				if ( v.committed !== v.to ) target = junctionSpeed( v, this.elapsed, distance, target );

			}

		}
		// the vehicle ahead on the same edge (moving the same way) or a wreck in the lane
		let gap = 1e9, wreck = false;
		for ( const o of this.vehicles ) {

			if ( o === v || o.curve ) continue;
			if ( o.from === v.from && o.to === v.to && ! o.parked ) {

				const d = o.s - v.s;
				if ( d > 0 && d < gap ) {

					gap = d - o.len * 0.5 - v.len * 0.5;
					wreck = ! o.alive || o.disabled;

				}

			}

		}

		if ( gap < 40 ) target = Math.min( target, Math.max( 0, ( gap - 4 ) * 0.7 ) );
		const acc = target > v.speed ? 2.4 : 6;
		v.speed += Math.max( - acc * dt, Math.min( acc * dt, target - v.speed ) );
		if ( v.speed < 0.3 && wreck && gap < 16 ) {

			// stuck behind a wreck: turn round
			v.blockT += dt;
			if ( v.blockT > 3 ) {

				this.uTurn( v );
				v.blockT = 0;
				v.route = null;
				v.speed = 2.5;

			}

		} else v.blockT = 0;

		const step = v.speed * dt;
		if ( v.curve ) {

			const c = v.curve;
			c.u += step / c.len;
			if ( c.u >= 1 ) {

				v.from = c.at;
				v.committed = null;
				v.to = c.next;
				v.s = c.turn1 + ( c.u - 1 ) * c.len;
				v.curve = null;

			} else {

				const u = c.u, a = ( 1 - u ) * ( 1 - u ), b = 2 * ( 1 - u ) * u, d = u * u;
				const x = a * c.p0.x + b * c.p1.x + d * c.p2.x, z = a * c.p0.z + b * c.p1.z + d * c.p2.z;
				const tx = 2 * ( 1 - u ) * ( c.p1.x - c.p0.x ) + 2 * u * ( c.p2.x - c.p1.x ), tz = 2 * ( 1 - u ) * ( c.p1.z - c.p0.z ) + 2 * u * ( c.p2.z - c.p1.z );
				v.position.set( x, 0, z );
				v.yaw = Math.atan2( - tz, tx );
				v.mesh.rotation.y = v.yaw;
				return;

			}

		}

		v.s += step;
		const L = Math.hypot( v.to.x - v.from.x, v.to.z - v.from.z );
		const turn0 = this.turnOf( v.from, v.to );
		if ( v.s >= L - turn0 ) {

			// into the intersection: a curve from this lane to the next one
			const next = this.pickNext( v, v.from, v.to );
			const turn1 = this.turnOf( v.to, next );
			const p0 = this.lanePoint( v.from, v.to, L - turn0, this.laneOf( v.from, v.to ) );
			const p2 = this.lanePoint( v.to, next, turn1, this.laneOf( v.to, next ) );
			// control point: where the two lanes' lines cross (nearly straight on, or a U-turn: halfway)
			const d0x = ( v.to.x - v.from.x ) / L, d0z = ( v.to.z - v.from.z ) / L;
			const L1 = this.edgeLen( v.to, next ) || 1;
			const d1x = ( next.x - v.to.x ) / L1, d1z = ( next.z - v.to.z ) / L1;
			const den = d0x * d1z - d0z * d1x;
			let p1 = p0.clone().lerp( p2, 0.5 );
			if ( next === v.from ) p1 = new Vector3( v.to.x + d0x * Math.max( 4, turn0 ), 0, v.to.z + d0z * Math.max( 4, turn0 ) );
			else if ( Math.abs( den ) > 0.15 ) {

				const t = ( ( p2.x - p0.x ) * d1z - ( p2.z - p0.z ) * d1x ) / den;
				if ( t > 0 && t < turn0 + turn1 + 10 ) p1 = new Vector3( p0.x + d0x * t, 0, p0.z + d0z * t );

			}

			v.curve = { p0, p1, p2, u: 0, len: Math.max( 0.5, p0.distanceTo( p1 ) + p1.distanceTo( p2 ) ), at: v.to, next, turn1 };
			return;

		}

		this.placeOnEdge( v );

	}

	updateToss( v, dt ) {

		const t = v.toss;
		t.vy -= 9.8 * dt;
		t.y += t.vy * dt;
		v.position.x += t.vx * dt;
		v.position.z += t.vz * dt;
		t.rx += t.wx * dt;
		t.rz += t.wz * dt;
		if ( t.y <= 0 && t.vy < 0 ) {

			t.y = 0;
			v.toss = null;
			t.rx = Math.max( - 0.5, Math.min( 0.5, t.rx ) );
			t.rz = Math.max( - 0.5, Math.min( 0.5, t.rz ) );

		}

		v.position.y = Math.max( 0, t.y );
		v.mesh.rotation.x = t.rx;
		v.mesh.rotation.z = t.rz;

	}

	// destroyed where it stood: a direct hit shatters it (the upper body torn into panels thrown away
	// from the blast), anything else in the kill radius is crumpled; it burns
	kill( v, ex, ez ) {

		if ( ! v.alive ) return false;
		v.alive = false;
		// a moving vehicle is not stopped by the hit: the burning wreck rolls on, slowing, drifting
		// off its line (no one at the wheel), for several metres
		v.roll = v.speed > 1 && ! v.parked && ! v.disabled ? v.speed * ( 0.85 + this.rand() * 0.2 ) : 0;
		v.rollDecel = 4 + this.rand() * 2.5;
		v.rollYaw = ( this.rand() - 0.5 ) * 0.5;
		v.speed = 0;
		v.curve = null;
		v.burn = 1;
		const dx = v.position.x - ex, dz = v.position.z - ez, d = Math.hypot( dx, dz );
		v.wreck = d < 3 ? 'shatter' : 'crumple';
		// the blast direction in the vehicle's own frame (x forward, z right)
		const c = Math.cos( v.yaw ), s = Math.sin( v.yaw );
		const away = d > 0.01 ? { x: ( dx * c - dz * s ) / d, z: ( dx * s + dz * c ) / d } : { x: 1, z: 0 };
		v.mesh.geometry = buildVehicleGeometry( v.kind, v.index, { tint: v.tint, wreck: v.wreck, seed: v.index * 7 + 3, away, rolling: v.roll > 0 } );
		return true;

	}

	// turn round where it stands: an arc forward and across onto the opposite lane, a few metres back
	uTurn( v ) {

		const L = this.edgeLen( v.from, v.to ) || 1;
		const fx = ( v.to.x - v.from.x ) / L, fz = ( v.to.z - v.from.z ) / L;
		const p0 = v.position.clone();
		const back = Math.max( 0.5, Math.min( L - 0.5, L - v.s + 2 ) );
		const p2 = this.lanePoint( v.to, v.from, back, this.laneOf( v.to, v.from ) );
		const p1 = new Vector3( ( p0.x + p2.x ) / 2 + fx * 6, 0, ( p0.z + p2.z ) / 2 + fz * 6 );
		v.curve = { p0, p1, p2, u: 0, len: Math.max( 0.5, p0.distanceTo( p1 ) + p1.distanceTo( p2 ) ), at: v.to, next: v.from, turn1: back };

	}

	// a parked vehicle pulls out onto the nearest street, the way it faces (leash: stay in that district)
	depart( v, cruise, leash = null ) {

		let best = null, bd = Infinity;
		const fx = Math.cos( v.yaw ), fz = - Math.sin( v.yaw );
		for ( const a of this.nodes.values() ) for ( const b of a.out ) {

			const L = this.edgeLen( a, b ) || 1, ex = ( b.x - a.x ) / L, ez = ( b.z - a.z ) / L;
			if ( ex * fx + ez * fz < 0.6 ) continue;
			const t = Math.max( 0, Math.min( L, ( v.position.x - a.x ) * ex + ( v.position.z - a.z ) * ez ) );
			const d = Math.hypot( v.position.x - a.x - ex * t, v.position.z - a.z - ez * t );
			if ( d < bd ) {

				bd = d;
				best = [ a, b, t ];

			}

		}

		if ( ! best ) return false;
		v.parked = false;
		v.from = best[ 0 ];
		v.to = best[ 1 ];
		v.s = best[ 2 ];
		v.cruise = cruise;
		v.speed = 1;
		v.leash = leash;
		return true;

	}

	rollOut( v, dt ) {

		v.roll = Math.max( 0, v.roll - v.rollDecel * dt );
		v.yaw += v.rollYaw * dt * Math.min( 1, v.roll / 4 );
		v.position.x += Math.cos( v.yaw ) * v.roll * dt;
		v.position.z -= Math.sin( v.yaw ) * v.roll * dt;
		v.mesh.rotation.y = v.yaw;

	}

	disable( v ) {

		if ( v.disabled || ! v.alive ) return;
		v.disabled = true;
		v.speed = 0;
		v.char = 0.3;

	}

	// tap / track: the vehicles near a ground point
	nearest( x, z, maxD ) {

		let best = null, bd = maxD;
		for ( const v of this.vehicles ) {

			const d = Math.hypot( v.position.x - x, v.position.z - z );
			if ( d < bd ) {

				bd = d;
				best = v;

			}

		}

		return best;

	}

}

export { STREET };
