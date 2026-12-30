const results = {
	intact: 'NO EFFECT ON TARGET. STILL INTACT.',
	partial: 'COPY THE HIT. TASKING UNCHANGED.',
	keepfire: 'SABER, TARGET STILL UP. KEEP FIRING.',
	continuefire: 'NO EFFECT. CONTINUE FIRING.',
	goodhits: 'GOOD HITS. STILL ACTIVE. KEEP FIRING.',
	comeagain: 'SABER, MISSILE MISSED. COME AROUND AND RE-ENGAGE.',
	reattack: 'NO EFFECT. TURN AROUND AND RE-ENGAGE.',
};

// The radio reports the current mission decision. It never authorizes a shot.
export class ApacheComms {

	constructor( audio ) {

		this.audio = audio;
		this.nextRequest = 0;
		this.pending = false;
		this.reports = [];
		this.alternate = false;
		this.losses = 0;
		this.lastLoss = - Infinity;
		this.calls = new Map();
		this.lastSpoken = new Map();
		this.nextGunReport = 0;
		this.gunMisses = 0;
		this.missileMisses = 0;

	}

	// Replace pending observations and expire stale ones during long replies.
	queue( strike, key, name, delay = 0, lifetime = 2.5 ) {

		const now = strike.t();
		this.calls.set( key, { name, at: now + delay, until: now + delay + lifetime } );

	}

	playCall( strike, key ) {

		const call = this.calls.get( key ), now = strike.t();
		if ( ! call || now < call.at || this.audio.radio ) return false;
		this.calls.delete( key );
		const last = this.lastSpoken.get( call.name ) ?? - Infinity;
		if ( now > call.until || now - last < ( key === 'firing' ? 25 : 3 ) ) return false;
		if ( key === 'pilotReply' ) {

			if ( strike.sensor.ac.phase !== 'runin' ) return false;
			strike.say( 'PILOT', 'COPY, COMING AROUND.' );

		}
		if ( key === 'result' ) {

			// The channel may have been busy through a clearance change or a kill.
			const { objective, gun } = call.shot;
			if ( objective !== strike.active() || ! strike.cleared() || ! objective.refs.some( ref => strike.refAlive( ref ) ) ) return false;
			if ( gun ) {

				if ( now < this.nextGunReport ) return false;
				this.nextGunReport = now + 9;
				if ( call.name === 'keepfire' || call.name === 'continuefire' ) this.gunMisses ++;

			} else if ( call.name === 'comeagain' || call.name === 'reattack' ) this.missileMisses ++;
			strike.say( 'HAMMER', results[ call.name ] );

		}
		this.audio.voice( call.name );
		this.lastSpoken.set( call.name, now );
		return true;

	}

	// Compare the objective at the start of a burst with its state after
	// the last impact. A damaged vehicle can still be moving.
	beginShot( strike, gun ) {

		this.latestShot = null;
		this.calls.delete( 'result' );
		if ( gun ) this.queue( strike, 'firing', 'firing', 0, 0.55 );
		const objective = strike.active();
		if ( ! objective ) return;
		const refs = objective.refs.map( ref => ( { ref, hp: ref.hp, dmg: ref.dmg, alive: ref.alive } ) );
		this.latestShot = { objective, refs, gun, at: strike.t() };
		return this.latestShot;

	}

	outcome( strike, shot, affected ) {

		if ( ! shot || shot !== this.latestShot || shot.objective !== strike.active() || this.reports.length || this.lastLoss >= shot.at ) return;
		this.latestShot = null;
		const changed = shot.refs.some( ( { ref, dmg, hp, alive } ) => ref.dmg !== dmg || ref.hp !== hp || ref.alive !== alive );
		const partial = affected || changed;
		let name = partial ? 'partial' : 'intact';
		if ( shot.gun && strike.ammo.M230 > 0 ) {

			if ( changed ) name = 'goodhits';
			else if ( ! affected ) name = this.gunMisses % 2 ? 'continuefire' : 'keepfire';

		} else if ( ! shot.gun && ! partial && strike.ammo.HF > 0 ) {

			name = this.missileMisses % 2 ? 'reattack' : 'comeagain';

		}
		const at = strike.t();
		this.calls.set( 'result', { name, shot, at, until: at + 4 } );
		return partial ? 'partial' : 'miss';

	}

	reposition( strike, automatic ) {

		this.turn = { automatic, objective: strike.active(), at: strike.t() };
		this.callPilot( strike );

	}

	callPilot( strike ) {

		const turn = this.turn;
		// Never interrupt a call or play an old request after the turn is complete.
		if ( strike.sensor.ac.phase !== 'runin' || ! strike.outOfPosition() ||
			turn.objective !== strike.active() || strike.t() - turn.at > 4 ) {

			this.turn = null;
			return;

		}
		if ( this.audio.radio || this.reports.length ) return;
		this.turn = null;
		strike.me( turn.automatic ? 'PILOT, BRING US AROUND. GET US IN POSITION.' : 'PILOT, GET US IN POSITION.' );
		this.audio.voice( turn.automatic ? 'around' : 'position' );
		this.calls.delete( 'pilot' );
		const duration = this.audio.radio?.buffer?.duration ?? ( turn.automatic ? 2.75 : 1.9 );
		this.queue( strike, 'pilotReply', 'turning', duration + 0.2 );

	}

	request( strike ) {

		const objective = strike.active();
		if ( strike.rescue || strike.mode !== 'play' || ! objective || this.pending || this.reports.length || strike.t() < this.nextRequest ) return;
		this.objective = objective;
		this.pending = true;
		this.due = strike.t() + 2.9;
		this.nextRequest = this.due + 2.5;
		strike.me( 'HAMMER, SABER 26. REQUEST PERMISSION TO ENGAGE.' );
		this.audio.voice( 'request' );

	}

	// A single impact may complete several objectives. Keep their IDs together
	// in the subtitle and leave an audible gap between the two speakers.
	destroyed( strike, id ) {

		this.calls.delete( 'result' );
		this.calls.delete( 'impact' );
		const last = this.reports.at( -1 );
		if ( last && ! last.reported ) last.ids.push( id );
		else this.reports.push( { ids: [ id ], time: strike.t(), at: strike.t() + 0.7 } );

	}

	report( strike ) {

		const call = this.reports[ 0 ];
		if ( this.audio.radio || strike.t() < call.at ) return;
		if ( ! call.reported ) {

			strike.me( ( this.alternate ? 'CONFIRMED. ' : 'HAMMER, ' ) + 'TGT ' + call.ids.join( ', ' ) + ' DESTROYED.' );
			this.audio.voice( this.alternate ? 'confirmed' : 'destroyed' );
			call.reported = true;
			call.at = strike.t() + 2.35;
			return;

		}
		// Include damage earlier in the same burst and any subsequent warnings.
		if ( this.lastLoss >= call.time - 4 ) {

			strike.say( 'HAMMER', 'COPY, SABER 26.' );
			this.audio.voice( 'copy' );

		} else {

			strike.say( 'HAMMER', this.alternate ? 'ROGER THAT. GOOD JOB, SABER.' : 'COPY, SABER 26. GOOD JOB.' );
			this.audio.voice( this.alternate ? 'roger' : 'goodjob' );

		}
		this.alternate = ! this.alternate;
		this.reports.shift();
		if ( ! this.reports.length ) {

			this.queue( strike, 'handoff', strike.active() ? 'next' : 'complete', 2, 3 );

		}

	}

	reply( strike ) {

		this.pending = false;
		this.objective = strike.active();
		this.cleared = strike.cleared();
		this.audio.voice( this.cleared ? 'grant' : 'deny' );

	}

	update( strike ) {

		if ( strike.mode !== 'play' ) return;
		if ( strike.rescue ) {

			if ( strike.rescue.finished ) return;
			for ( const key of this.calls.keys() ) if ( this.playCall( strike, key ) ) return;
			this.audio.idle();
			return;

		}
		const objective = strike.active();
		if ( this.objective !== objective ) {

			this.nextGunReport = 0;
			this.calls.delete( 'result' );
			this.calls.delete( 'handoff' );
			this.calls.delete( 'pilotReply' );
			this.objective = objective;
			this.pending = false;
			this.cleared = undefined;
			this.nextRequest = strike.activeT + 1;

		}
		const st = strike.st;
		const losses = st.frat + st.civP + st.civV + st.civB + ( st.ffLost || 0 );
		if ( losses > this.losses ) {

			this.lastLoss = strike.t();
			this.calls.delete( 'result' );
			this.calls.delete( 'impact' );

		}
		this.losses = losses;
		if ( this.playCall( strike, 'warning' ) || this.playCall( strike, 'secondary' ) ) return;
		// The last objective has no successor, but still needs both calls.
		if ( this.reports.length ) return this.report( strike );
		if ( this.turn ) this.callPilot( strike );
		if ( this.playCall( strike, 'pilotReply' ) ) return;
		if ( ! objective ) {

			this.playCall( strike, 'handoff' );
			return;

		}
		if ( this.pending ) {

			if ( strike.t() < this.due || this.audio.radio ) return;
			strike.say( 'HAMMER', strike.cleared() ? 'SABER 26, CLEARED TO ENGAGE.' : 'NEGATIVE. PERMISSION DENIED. HOLD FIRE.' );
			this.reply( strike );

		} else if ( this.cleared === undefined && strike.t() >= this.nextRequest ) {

			if ( ! this.audio.radio ) this.request( strike );

		} else if ( this.cleared !== undefined && strike.cleared() !== this.cleared ) this.reply( strike );
		else {

			if ( this.audio.radio ) return;
			if ( this.playCall( strike, 'result' ) || this.playCall( strike, 'firing' ) ||
				this.playCall( strike, 'impact' ) || this.playCall( strike, 'handoff' ) ) return;
			for ( const key of this.calls.keys() ) {

				if ( this.playCall( strike, key ) ) return;

			}
			if ( this.cleared !== undefined ) this.audio.idle();

		}

	}

}
