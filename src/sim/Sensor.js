import { MQ9 } from '../data/Platforms.js';
import { MathUtils, Vector3 } from '../engine/index.js';

// The aircraft and its sensor ball (ported from the original reaper-ir-strike.html: same orbit, field
// of view steps, slew and tracking behaviour).
//
// Aircraft: an orbit of radius R at altitude `alt` (m above the target area) around `centre` (the target on
// the right, azimuth +90); a helicopter ('helo', Platforms.js) orbits the same way, turns in for a firing run
// (runIn: heading at the sensor point), breaks off at minR (turning to put the target back on its right) and
// re-enters its orbit round the target. A gimbal limit (the Apache's TADS: 120 deg either side of the nose)
// stops the line of sight at the limit.
// Sensor: looks at the sensor point of interest (SPI) on the ground; the operator slews the commanded
// SPI (keys, drag, tap) and the gimbal follows it; a track locks the SPI to a moving object; the
// field of view switches directly between the active sensor's named stages.
const D2R = Math.PI / 180;
const ease = ( t ) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * ( 3 - 2 * t );

export class Sensor {

	// platform: Platforms.js (flight, orbit, fovs per sensor, gimbal)
	constructor( { centre = new Vector3( 0, 0, 0 ), platform = null } = {} ) {

		const o = platform ? platform.orbit : { R: 4000, alt: 4500, speed: 75 };
		this.flight = platform ? platform.flight : 'orbit';
		this.gimbal = platform ? platform.gimbal : null;
		this.gimbalLimit = false;
		this.ac = { centre: centre.clone(), R: o.R, alt: o.alt, w: o.speed / o.R, ang: Math.random() * Math.PI * 2, pos: new Vector3(), hdg: 0, speed: o.speed };
		if ( this.flight === 'helo' ) {

			// the helicopter's own state: position, track angle psi (math angle in x / z), the pilot's phase
			const a = this.ac;
			Object.assign( a, { oc: centre.clone(), x: centre.x + o.R * Math.cos( a.ang ), z: centre.z + o.R * Math.sin( a.ang ), psi: a.ang + Math.PI / 2, phase: 'orbit', t0: 0, turn: o.speed / ( o.turnR || 300 ), minR: o.minR || 900 } );

		}

		this.fovSets = ( platform || MQ9 ).fovs;
		this.fovNameSets = ( platform || MQ9 ).fovNames;
		this.fovs = this.fovSets.IR;
		this.fovNames = this.fovNameSets.IR;
		this.zoomIndex = 1;
		this.zoomChanged = false;
		this.focus = 0;
		this.spi = new Vector3();
		this.spiCmd = new Vector3();
		this.spiY = 0;
		this.track = null; // { position: Vector3, len }
		this.manualOnly = false;
		// point track: the aim point's offset from the target (the operator slews it, the lock holds),
		// coasting (target hidden: the tracker follows its predicted path), the moment a track was lost
		this.trackOffset = new Vector3();
		this.coastT = 0;
		this.trackVel = new Vector3();
		this.lostT = - 9;
		this.visible = null; // ( target ) => bool: the line of sight to it is clear (set by the app)
		this.maxOffset = 30;
		this.maxCoast = 4;
		this.trackPrev = null;
		this.cue = null;
		this.noTrackT = - 9;
		this.lockT = 0;
		this.t = 0;
		this.limit = 1800;
		this.updateAircraft( 0 );

	}

	updateAircraft( dt ) {

		if ( this.flight === 'helo' ) return this.updateHelo( dt );
		const a = this.ac;
		a.ang += a.w * dt;
		a.pos.set( a.centre.x + a.R * Math.cos( a.ang ), a.alt, a.centre.z + a.R * Math.sin( a.ang ) );
		const vx = - Math.sin( a.ang ), vz = Math.cos( a.ang );
		a.hdg = ( Math.atan2( vx, - vz ) / D2R + 360 ) % 360;

	}

	// the pilot: orbit (the target on the right, steering back onto the circle), run in at the sensor point,
	// break off (turning until the target is on the right again), then orbit round where the target was
	updateHelo( dt ) {

		const a = this.ac, T = this.spi, t = this.t;
		const bT = Math.atan2( T.z - a.z, T.x - a.x ), dT = Math.hypot( T.x - a.x, T.z - a.z );
		const wrap = ( r ) => Math.atan2( Math.sin( r ), Math.cos( r ) );
		let des = a.psi;
		if ( a.phase === 'orbit' ) {

			const ox = a.x - a.oc.x, oz = a.z - a.oc.z, r = Math.hypot( ox, oz ) || 1, ang = Math.atan2( oz, ox );
			const k = MathUtils.clamp( ( r - a.R ) / a.R * 2.5, - 1, 1 );
			des = Math.atan2( Math.cos( ang ) - k * oz / r, - Math.sin( ang ) - k * ox / r );

		} else if ( a.phase === 'runin' ) {

			des = bT;
			if ( dT < a.minR || t - a.t0 > 55 ) {

				a.phase = 'break';
				a.t0 = t;

			}

		} else if ( a.phase === 'break' ) {

			des = bT - Math.PI / 2;
			if ( Math.abs( wrap( bT - a.psi - Math.PI / 2 ) ) < 0.25 || t - a.t0 > 30 ) {

				a.phase = 'orbit';
				a.oc.set( T.x, 0, T.z );
				a.R = MathUtils.clamp( dT, 1400, 2400 );

			}

		}

		const turn = MathUtils.clamp( wrap( des - a.psi ), - a.turn * dt, a.turn * dt );
		a.psi += turn;
		a.bank = MathUtils.lerp( a.bank || 0, dt > 0 ? turn / dt / a.turn : 0, 1 - Math.exp( - dt * 3 ) );
		a.x += Math.cos( a.psi ) * a.speed * dt;
		a.z += Math.sin( a.psi ) * a.speed * dt;
		a.pos.set( a.x, a.alt + 4 * Math.sin( t * 0.21 ) + 1.5 * Math.sin( t * 0.83 ), a.z );
		a.hdg = ( Math.atan2( Math.cos( a.psi ), - Math.sin( a.psi ) ) / D2R + 360 ) % 360;

	}

	// a helicopter: the pilot turns in at the sensor point for a firing run (false: already running in)
	runIn() {

		const a = this.ac;
		if ( this.flight !== 'helo' || a.phase === 'runin' ) return false;
		a.phase = 'runin';
		a.t0 = this.t;
		return true;

	}

	// the line of sight's azimuth from the nose (deg, + right)
	losAz() {

		const a = this.ac;
		const brg = Math.atan2( this.spi.x - a.pos.x, - ( this.spi.z - a.pos.z ) ) / D2R;
		return ( ( brg - a.hdg ) % 360 + 540 ) % 360 - 180;

	}

	get fov() { return this.fovs[ this.zoomIndex ]; }

	fovName() { return this.fovNames[ this.zoomIndex ]; }

	// The two channels can have different optics. Keep the closest framing.
	useFovs( mode ) {

		const next = this.fovSets[ mode ];
		if ( ! next || next === this.fovs ) return;
		const current = this.fov;
		let j = 0;
		for ( let i = 1; i < next.length; i ++ ) {

			if ( Math.abs( Math.log( next[ i ] / current ) ) < Math.abs( Math.log( next[ j ] / current ) ) ) j = i;

		}
		this.fovs = next;
		this.fovNames = this.fovNameSets[ mode ];
		this.zoomIndex = j;
		this.focus = 1;

	}

	// ground width of the view at the SPI (m)
	viewWidth() {

		return 2 * this.ac.pos.distanceTo( new Vector3( this.spi.x, this.spiY, this.spi.z ) ) * Math.tan( this.fov * D2R / 2 );

	}

	slant() {

		return this.ac.pos.distanceTo( new Vector3( this.spi.x, this.spiY, this.spi.z ) );

	}

	setManualOnly( enabled ) {

		if ( this.manualOnly === enabled ) return;
		this.manualOnly = enabled;
		if ( enabled ) {

			this.breakTrack();
			// A pending auto-cue must not reacquire, even after another weapon change.
			if ( this.cue?.obj ) this.cue = null;

		}

	}

	breakTrack() {

		if ( this.track ) {

			this.spiCmd.copy( this.spi );
			this.spiCmd.y = 0;
			this.track = null;

		}

		this.trackOffset.set( 0, 0, 0 );
		this.coastT = 0;

	}

	get coasting() {

		return !! this.track && this.coastT > 0;

	}

	lock( obj ) {

		if ( this.manualOnly ) return;
		this.track = obj;
		this.trackPrev = null;
		this.trackOffset.set( 0, 0, 0 );
		this.trackVel.set( 0, 0, 0 );
		this.coastT = 0;
		this.cue = null;
		this.lockT = this.t;

	}

	// slew by ground metres (world x / z): with a lock the aim point moves on the target (too far off and
	// the lock breaks); without, the sensor point moves
	slewWorld( dx, dz ) {

		this.cue = null;
		if ( this.track ) {

			this.trackOffset.x += dx;
			this.trackOffset.z += dz;
			if ( Math.hypot( this.trackOffset.x, this.trackOffset.z ) > this.maxOffset ) {

				this.breakTrack();
				this.spiCmd.x += dx;
				this.spiCmd.z += dz;

			}

			return;

		}

		this.spiCmd.x += dx;
		this.spiCmd.z += dz;

	}

	// lock onto the nearest of `objects` ({ position }) under the crosshair
	trackToggle( objects = [] ) {

		if ( this.manualOnly ) return;
		if ( this.track ) {

			this.breakTrack();
			return;

		}

		const cap = Math.max( 18, this.viewWidth() * 0.15 );
		let best = null, bd = cap;
		for ( const o of objects ) {

			const d = Math.hypot( o.position.x - this.spi.x, o.position.z - this.spi.z );
			if ( d < bd ) {

				bd = d;
				best = o;

			}

		}

		if ( best ) this.lock( best );
		else this.noTrackT = this.t;

	}

	// slew smoothly to a point (get: () => { x, z }), locking onto `obj` on arrival
	cueTo( get, obj = null ) {

		this.breakTrack();
		const p = get();
		if ( this.manualOnly ) {

			// Only visit the position at the instant of the cue. Never follow the object.
			const point = { x: p.x, z: p.z };
			get = () => point;
			obj = null;

		}
		const d = Math.hypot( p.x - this.spi.x, p.z - this.spi.z );
		this.cue = { fx: this.spi.x, fz: this.spi.z, t: 0, dur: MathUtils.clamp( d / 650, 0.7, 2.2 ), get, obj };

	}

	setZoomStage( index ) {

		const next = MathUtils.clamp( index, 0, this.fovs.length - 1 );
		if ( next === this.zoomIndex ) return;
		this.zoomIndex = next;
		this.focus = 0.58;

	}

	zoomStep( dir ) {

		if ( ! dir ) return;
		this.zoomChanged = true;
		this.setZoomStage( this.zoomIndex + Math.sign( dir ) );

	}

	// slew the commanded SPI by ground metres along the view (fwd) and across it (right)
	slewGround( right, fwd ) {

		let fx = this.spi.x - this.ac.pos.x, fz = this.spi.z - this.ac.pos.z;
		const l = Math.hypot( fx, fz ) || 1;
		fx /= l;
		fz /= l;
		// with a lock the aim point moves slower (fine adjustment on the target)
		const k = this.track ? 0.25 : 1;
		this.slewWorld( ( - fz * right + fx * fwd ) * k, ( fx * right + fz * fwd ) * k );

	}

	// keys: { x: -1..1 right, y: -1..1 forward }
	update( dt, keys = { x: 0, y: 0 } ) {

		this.t += dt;
		this.updateAircraft( dt );
		if ( keys.x || keys.y ) this.slewGround( keys.x * this.viewWidth() * 0.55 * dt, keys.y * this.viewWidth() * 0.55 * dt );
		if ( this.cue ) {

			const c = this.cue;
			c.t += dt;
			const g = c.get(), k = ease( c.t / c.dur );
			this.spiCmd.set( MathUtils.lerp( c.fx, g.x, k ), 0, MathUtils.lerp( c.fz, g.z, k ) );
			if ( c.t >= c.dur ) {

				if ( c.obj ) this.lock( c.obj );

				this.cue = null;

			}

		}

		if ( this.track ) {

			const p = this.track.position;
			const seen = ! this.visible || this.visible( this.track );
			if ( seen ) {

				// tracking: follow the target, learn its velocity; reacquired after a coast
				if ( this.trackPrev && dt > 0 ) {

					const k = 1 - Math.exp( - dt * 4 );
					this.trackVel.x += ( ( p.x - this.trackPrev.x ) / dt - this.trackVel.x ) * k;
					this.trackVel.z += ( ( p.z - this.trackPrev.z ) / dt - this.trackVel.z ) * k;

				}

				if ( this.coastT > 0 ) this.lockT = this.t;
				this.coastT = 0;
				this.trackPrev = { x: p.x, z: p.z };
				this.spiCmd.set( p.x + this.trackOffset.x, 0, p.z + this.trackOffset.z );

			} else {

				// coast: the predicted path from the last fix; lost after a few seconds
				this.coastT += dt;
				const lx = this.trackPrev ? this.trackPrev.x : p.x, lz = this.trackPrev ? this.trackPrev.z : p.z;
				// the prediction damps (a hit vehicle slows, the tracker trusts its old velocity less)
				const tau = 1.2, s = tau * ( 1 - Math.exp( - this.coastT / tau ) );
				this.spiCmd.set( lx + this.trackVel.x * s + this.trackOffset.x, 0, lz + this.trackVel.z * s + this.trackOffset.z );
				// a destroyed target: held until the strike's dust clears (then reacquired on the wreck)
				const maxCoast = this.track.alive === false ? 16 : this.maxCoast;
				if ( this.coastT > maxCoast ) {

					this.track = null;
					this.trackPrev = null;
					this.coastT = 0;
					this.trackOffset.set( 0, 0, 0 );
					this.lostT = this.t;

				}

			}

		} else this.trackPrev = null;

		this.spiCmd.x = MathUtils.clamp( this.spiCmd.x, this.ac.centre.x - this.limit, this.ac.centre.x + this.limit );
		this.spiCmd.z = MathUtils.clamp( this.spiCmd.z, this.ac.centre.z - this.limit, this.ac.centre.z + this.limit );
		const k = 1 - Math.exp( - dt * ( this.track ? 22 : 16 ) );
		this.spi.x += ( this.spiCmd.x - this.spi.x ) * k;
		this.spi.z += ( this.spiCmd.z - this.spi.z ) * k;
		// aim height: a vehicle's body, a person's chest (on a roof too); the ground otherwise
		const aimY = this.track ? this.track.position.y + ( this.track.model ? 1.1 : 0.9 ) : 0;
		this.spiY = MathUtils.lerp( this.spiY, aimY, 1 - Math.exp( - dt * 6 ) );
		this.focus = Math.max( 0, this.focus - dt * 3.6 );

	}

	// camera: on the aircraft, looking at the SPI, with the stabilised sight line's residual jitter
	applyCamera( camera, aspect, jolt = 0 ) {

		const hf = this.fov * D2R;
		camera.fov = aspect >= 1 ? 2 * Math.atan( Math.tan( hf / 2 ) / aspect ) / D2R : this.fov;
		camera.aspect = aspect;
		camera.updateProjectionMatrix();
		camera.position.copy( this.ac.pos );
		camera.up.set( 0, 1, 0 );
		// a gimbal limit: the line of sight stops at it (same depression, the azimuth held at the limit)
		const az = this.gimbal ? this.losAz() : 0;
		this.gimbalLimit = !! this.gimbal && Math.abs( az ) > this.gimbal;
		if ( this.gimbalLimit ) {

			const p = this.ac.pos, dx = this.spi.x - p.x, dz = this.spi.z - p.z, hor = Math.hypot( dx, dz );
			const b = ( this.ac.hdg + Math.sign( az ) * this.gimbal ) * D2R;
			camera.lookAt( p.x + Math.sin( b ) * hor, this.spiY, p.z - Math.cos( b ) * hor );

		} else camera.lookAt( this.spi.x, this.spiY, this.spi.z );
		const t = this.t, remote = this.flight === 'orbit';
		// Keep residual drift subtle even at the narrowest field of view.
		const j = remote ? Math.min( 0.000025, hf * 0.00068 ) : 0.000032;
		if ( remote ) {

			camera.rotateX( j * ( 1.4 * Math.sin( t * 0.34 ) + 0.09 * Math.sin( t * 14.6 ) ) );
			camera.rotateY( j * ( 1.2 * Math.cos( t * 0.47 ) + 0.08 * Math.cos( t * 12.9 ) ) );

		}
		camera.rotateX( ( Math.sin( t * 1.9 ) + 0.6 * Math.sin( t * 5.3 + 1.3 ) ) * j + jolt * 0.0022 * Math.sin( t * 47 ) );
		camera.rotateY( ( Math.sin( t * 1.3 + 0.7 ) + 0.5 * Math.sin( t * 4.1 ) ) * j + jolt * 0.0016 * Math.sin( t * 53 + 1 ) );
		camera.updateMatrixWorld();

	}

}
