// Optional assignments run alongside the primary story. Only the rescue
// sortie uses the dispatch channel as its primary objective.
export const assignments = {
	overwatch: [ 'Last shuttle', 'Find the van outside the depot. Hold it in view for 5 seconds to get the driver moving.' ],
	missile: [ 'Two exposures', 'Record the yard for 3 seconds on each sensor before the platform is lost.' ],
	convoy: [ 'Roll call', 'Track three different vehicles in the convoy for 2 seconds each.' ],
	hvt: [ 'Unbroken feed', 'Keep the sedan in view for 12 consecutive seconds while it moves.' ],
	tic: [ 'Radio silence', 'The patrol radio is down. Check both friendly vehicles for 3 seconds each.' ],
	scoot: [ 'Smoke trail', 'After the launch, follow the moving pickup for 10 seconds.' ],
	vbied: [ 'Early warning', 'Check the barrier at FF for 4 seconds before the truck starts moving.' ],
	meet: [ 'Two stories', 'Log both vehicles for 4 seconds each before the handover.' ],
};

const center = ( s, p ) => ! s.cue && ! s.gimbalLimit && Math.hypot( s.spi.x - p.x, s.spi.z - p.z ) < 9;
const following = ( s, v ) => v.alive && s.track === v && ! s.coasting && center( s, v.position );
const seconds = n => Math.max( 0, Math.ceil( n ) ) + 's';

export class Assignment {

	constructor( k ) {

		this.id = k.scenario;
		[ this.title, this.hint ] = assignments[ this.id ];
		this.log = new Map();
		this.progress = 0;
		this.state = 'open';
		this.index = -1;
		this.action = ( { overwatch: 'Find shuttle', tic: 'Visit patrol', vbied: 'Check FF', meet: 'Switch feed' } )[ this.id ];

	}

	visit( k ) {

		if ( this.state !== 'open' || ! this.action ) return;
		if ( this.id === 'vbied' ) return k.sensor.cueTo( () => k.ff, null );
		const list = this.id === 'overwatch' ? [ k.vDciv ] : this.id === 'tic' ? k.ff.vehicles : k.objs.map( o => o.refs[ 0 ] );
		this.index = ( this.index + 1 ) % list.length;
		if ( list[ this.index ] === k.sensor.track && list.length > 1 ) this.index = ( this.index + 1 ) % list.length;
		const v = list[ this.index ];
		if ( v.alive ) k.sensor.cueTo( () => v.position, v );

	}

	finish( k, ok, message ) {

		this.state = ok ? 'done' : 'closed';
		this.action = null;
		this.hint = message;
		if ( ok ) this.progress = 1;
		k.say( 'DISPATCH', message.toUpperCase() );

	}

	update( k, dt ) {

		if ( this.state !== 'open' ) return;
		const s = k.sensor, v = s.track;
		const record = ( key, length ) => {

			const t = Math.min( length, ( this.log.get( key ) || 0 ) + dt );
			this.log.set( key, t );
			return t;

		};
		switch ( this.id ) {

			case 'overwatch': {

				const van = k.vDciv;
				if ( ! van.alive || van.disabled ) return this.finish( k, false, 'The shuttle is out of service.' );
				if ( following( s, van ) ) this.progress = record( van, 5 ) / 5;
				if ( this.progress === 1 ) {

					k.departAll( [ van ], null, 9 );
					this.finish( k, true, 'Driver has the route. Shuttle leaving the depot.' );

				}
				break;

			}
			case 'missile': {

				const truck = k.objs[ 0 ].refs[ 0 ];
				if ( ! truck.alive ) return this.finish( k, false, 'The yard is obscured. Archive incomplete.' );
				if ( center( s, truck.position ) ) record( k.app.mode, 3 );
				const ir = this.log.get( 'IR' ) || 0, eo = this.log.get( 'EO' ) || 0;
				this.progress = ( ir + eo ) / 6;
				this.hint = 'Center the yard  /  IR ' + seconds( 3 - ir ) + '  ·  EO ' + seconds( 3 - eo );
				if ( this.progress === 1 ) this.finish( k, true, 'Both views received. Archive complete.' );
				break;

			}
			case 'convoy':
			case 'tic':
			case 'meet': {

				const convoy = this.id === 'convoy', patrol = this.id === 'tic';
				const list = convoy ? k.convoyRun.vs : patrol ? k.ff.vehicles : k.objs.map( o => o.refs[ 0 ] );
				const count = convoy ? 3 : 2, length = convoy ? 2 : patrol ? 3 : 4;
				if ( k.meet?.met ) return this.finish( k, false, 'The two feeds have merged.' );
				if ( list.includes( v ) && following( s, v ) ) record( v, length );
				const logged = list.filter( r => this.log.get( r ) === length ).length;
				const best = Math.max( 0, ...[ ...this.log.values() ].filter( n => n < length ) );
				this.progress = ( logged + best / length ) / count;
				this.hint = `${ logged }/${ count } logged · ${ patrol ? 'Patrol' : convoy ? 'Convoy' : 'Handover' } · Track each ${ length }s`;
				if ( logged >= count ) return this.finish( k, true, patrol ? 'Patrol accounted for. Radio contact restored.' : 'Vehicle log received.' );
				if ( list.filter( r => this.log.get( r ) === length || ( r.alive && ! r.escaped ) ).length < count )
					return this.finish( k, false, 'Contact lost. Log incomplete.' );
				break;

			}
			case 'hvt':
			case 'scoot': {

				const continuous = this.id === 'hvt', subject = continuous ? k.hvt.v : k.scoot.v;
				if ( ! subject.alive || subject.disabled ) return this.finish( k, false, 'The recording ended early.' );
				if ( ( continuous || k.scoot.launched ) && subject.speed > 1 && following( s, subject ) ) this.progress = Math.min( 1, this.progress + dt / ( continuous ? 12 : 10 ) );
				else if ( continuous ) this.progress = 0;
				if ( this.progress === 1 ) this.finish( k, true, 'Recording received. We have the full sequence.' );
				break;

			}
			case 'vbied': {

				const left = k.departure - k.t();
				if ( left <= 0 ) return this.finish( k, false, 'The early warning window has closed.' );
				this.hint = 'Watch FF for 4s · ' + seconds( left ) + ' left';
				if ( center( s, k.ff ) ) this.progress = record( 'ff', 4 ) / 4;
				if ( this.progress === 1 ) this.finish( k, true, 'Checkpoint received the warning.' );
				break;

			}

		}

	}

	get bonus() {

		return this.state === 'done' ? 500 : 0;

	}

}

// Each van transmits a different four-pulse identifier. The rescue team
// changes both its code and its location between sorties.
export class LostSignal {

	constructor( k ) {

		const codes = [ '1010', '0110', '1001', '0101', '1100', '0011' ];
		this.channels = [];
		for ( const id of [ 'A', 'B', 'C' ] ) {

			const [ a, b ] = k.pickEdge( 45, 170, 680 );
			const van = k.parkOn( a, b, k.traffic.edgeLen( a, b ) / 2, { kind: 'van', engine: 0.65, tint: [ 0.88, 0.84, 0.74 ] } );
			k.spots.push( { x: van.position.x, z: van.position.z, r: 140 } );
			this.channels.push( { id, van, code: codes.splice( Math.floor( k.rand() * codes.length ), 1 )[ 0 ], scan: 0 } );

		}
		this.team = this.channels[ Math.floor( k.rand() * 3 ) ];
		this.current = this.channels[ 0 ];
		this.phase = 'search';
		this.remaining = 105;
		this.contact = this.errors = 0;
		k.objs = [
			{ id: 'A', refs: [], wpn: 'SCAN', task: 'Find the clinic van by matching its four pulses.' },
			{ id: 'B', refs: [], wpn: 'LINK', task: 'Keep the van in view and restore the relay.' },
		];

	}

	cue( k, next = true ) {

		if ( this.finished ) return;
		if ( next && this.phase === 'search' ) this.current = this.channels[ ( this.channels.indexOf( this.current ) + 1 ) % 3 ];
		const v = this.current.van;
		k.sensor.cueTo( () => v.position, v );

	}

	send( k ) {

		if ( this.finished ) return;
		if ( this.phase !== 'search' ) return this.cue( k );
		if ( this.current.scan < 4 ) return k.say( 'DISPATCH', 'WAIT FOR ALL FOUR PULSES.' );
		if ( this.current.rejected ) return this.cue( k );
		if ( this.current !== this.team ) {

			this.current.rejected = true;
			this.errors ++;
			this.remaining = Math.max( 0, this.remaining - 8 );
			k.say( 'DISPATCH', 'WRONG CALL SIGN. EIGHT SECONDS LOST. TRY THE NEXT VAN.' );
			this.cue( k );
			return;

		}
		k.objs[ 0 ].done = true;
		this.phase = 'escort';
		k.departAll( [ this.team.van ], null, 10, { x: 0, z: 0, r: 820 } );
		this.cue( k, false );
		k.say( 'CLINIC', 'THAT’S US! BACKUP POWER IS FAILING. KEEP US IN VIEW.' );

	}

	update( k, dt ) {

		if ( this.finished ) return;
		this.remaining = Math.max( 0, this.remaining - dt );
		if ( this.remaining === 0 ) return this.finish( k, false );
		const s = k.sensor, ch = this.current;
		// The radio beacon can be read through a brief visual obstruction.
		this.receiving = center( s, ch.van.position );
		if ( this.phase === 'search' ) {

			if ( this.receiving ) ch.scan = Math.min( 4, ch.scan + dt );
			return;

		}
		if ( this.phase === 'switch' ) {

			if ( k.app.mode !== this.required ) return;
			this.phase = 'relay';
			k.say( 'DISPATCH', 'RECEIVER BACK ONLINE. USE CUE TO REJOIN THE VAN.' );

		}
		if ( ! this.receiving ) return;
		this.contact = Math.min( 16, this.contact + dt );
		if ( this.phase === 'escort' && this.contact >= 8 ) {

			this.contact = 8;
			this.phase = 'switch';
			s.breakTrack();
			this.required = k.app.mode === 'IR' ? 'EO' : 'IR';
			k.say( 'DISPATCH', 'VIDEO RELAY DOWN. SWITCH SENSOR TO ' + this.required + '.' );

		}
		if ( this.contact >= 16 ) this.finish( k, true );

	}

	finish( k, success ) {

		this.finished = true;
		this.success = success;
		k.objs[ 1 ].done = success;
		k.say( 'DISPATCH', success ? 'CLINIC HAS THE LINK. THE MEDICAL TEAM IS SAFE.' : 'BEACON SILENT. THE BACKUP BATTERY IS FLAT.' );
		k.endAt = k.t() + 4;

	}

	debrief() {

		const found = this.phase !== 'search';
		return {
			eyebrow: 'LOST SIGNAL',
			title: this.success ? 'Medical team back online' : found ? 'Relay lost in transit' : 'Beacon went silent',
			rows: [ [ 'Clinic van', found ? 'Identified' : 'Missing', ! found ], [ 'Wrong calls', this.errors, this.errors > 0 ],
				[ 'Relay contact', Math.floor( this.contact ) + ' / 16s', ! this.success ], [ 'Battery left', seconds( this.remaining ), false ] ],
			score: ( found ? 1000 : 0 ) + ( this.success ? 1500 + Math.floor( this.remaining ) * 10 : 0 ),
		};

	}

}
