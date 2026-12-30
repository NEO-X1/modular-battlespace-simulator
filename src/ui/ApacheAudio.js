// All sounds are local. Begin decoding on the user gesture that starts the sortie.
// Keep both halves of a conversation together. A main-channel call cancels the reply.
// The station's optional side channel is silent until the operator turns it up.
const remoteChatter = [ [ 'net0', 'net1' ], [ 'base10' ] ];
// Short acknowledgements and signal reports. No repeated check-ins with Hammer.
const cockpitChatter = [
	[ 'net0', 'net1' ], [ 'net2', 'net3' ], [ 'crew3', 'base3' ], [ 'base2', 'crew2' ],
	[ 'base8' ], [ 'base9' ], [ 'base10' ],
];
const cannonRounds = [ 'cannon-1', 'cannon-2', 'cannon-3', 'cannon-4', 'cannon-5' ];
const clips = [ 'rotor', 'cabin', 'switch', 'cannon-0', ...cannonRounds, 'cannon-stop', 'launch', 'request', 'grant', 'deny', 'rifle',
	'destroyed', 'confirmed', 'goodjob', 'roger', 'copy', 'around', 'position', 'intact', 'partial',
	'keepfire', 'continuefire', 'goodhits', 'comeagain', 'reattack',
	'civ', 'friendly', 'near', 'close', 'escaped', 'complete', 'next',
	'firing', 'empty', 'smoke', 'hit', 'turning', 'steady', ...cockpitChatter.flat() ];

// The remote station hears the network and its own switches, never the helicopter.
const remoteClips = [ 'station', 'switch', 'rifle', 'confirmed', 'destroyed', 'escaped', 'deny', 'friendly', 'civ', ...remoteChatter.flat() ];

export class ApacheAudio {

	constructor( { ground = false } = {} ) {

		this.ground = ground;
		this.samples = {};
		this.sources = new Set();
		this.volume = 0.7;
		this.active = false;
		this.chatterVolume = ground ? 0 : 0.3;
		this.nextChatter = ground ? 60 : 22;
		this.conversations = [ ...( ground ? remoteChatter : cockpitChatter ) ];
		this.exchange = [];
		this.burstUntil = 0;
		this.rotors = {};

	}

	async start() {

		if ( ! window.AudioContext ) return;
		try {

			const ctx = this.ctx = new AudioContext();
			const bus = this.bus = ctx.createGain();
			bus.gain.value = this.volume;
			const compressor = bus.connect( ctx.createDynamicsCompressor() );
			// The receiver meter taps the radio before room noise and switch sounds.
			const receiver = this.receiver = ctx.createGain();
			receiver.connect( bus );
			// Other crews share a softer, narrower channel just left of the main radio.
			this.sideBus = ctx.createGain();
			this.sideBus.gain.value = this.chatterVolume;
			const filter = ctx.createBiquadFilter(), pan = ctx.createStereoPanner();
			filter.type = 'lowpass';
			filter.frequency.value = 2500;
			pan.pan.value = -0.26;
			this.sideBus.connect( filter ).connect( pan ).connect( receiver );
			if ( ! this.ground ) {

				// Emphasize transmission harmonics in the cabin recording under load.
				const drive = this.drive = ctx.createBiquadFilter();
				drive.type = 'peaking';
				drive.frequency.value = 735;
				drive.Q.value = 8;
				drive.gain.value = 4;
				drive.connect( bus );

				// Round off brief peaks when several shots overlap a radio call.
				// Leave normal speech and quieter cockpit sounds unchanged.
				const trim = ctx.createGain(), limiter = ctx.createWaveShaper();
				trim.gain.value = 0.5;
				limiter.curve = Float32Array.from( { length: 4097 }, ( _, i ) => {

					const x = i / 1024 - 2, over = Math.abs( x ) - 0.7;
					return over <= 0 ? x : Math.sign( x ) * ( 0.7 + 0.26 * Math.tanh( over / 0.26 ) );

				} );
				compressor.connect( trim ).connect( limiter ).connect( ctx.destination );
				this.output = limiter;

			} else {

				compressor.connect( ctx.destination );
				this.output = compressor;
				this.meter = ctx.createAnalyser();
				this.meter.fftSize = 2048;
				this.wave = new Float32Array( this.meter.fftSize );
				receiver.connect( this.meter );

			}
			this.active = true;
			await ctx.resume();
			const names = this.ground ? remoteClips : clips;
			const loaded = await Promise.allSettled( names.map( async name => {

				const response = await fetch( import.meta.env.BASE_URL + 'audio/apache/' + name + '.wav' );
				this.samples[ name ] = await ctx.decodeAudioData( await response.arrayBuffer() );
				if ( name === 'rotor' || name === 'cabin' ) this.startRotor( name );
				if ( name === 'station' ) this.startRoom();

			} ) );
			loaded.forEach( ( result, i ) => {

				if ( result.status === 'rejected' ) console.warn( 'Could not load sound', names[ i ], result.reason );

			} );

		} catch ( error ) {

			this.active = false;
			console.warn( 'Audio unavailable', error );

		}

	}

	setActive( active ) {

		this.active = active;
		if ( ! this.ctx ) return;
		if ( ! active ) {

			for ( const source of this.sources ) source.stop();
			this.radio = null;
			this.background = null;
			this.exchange = [];
			this.burstUntil = 0;
			this.rotors = {};
			this.room = null;

		} else {

			this.ctx.resume();
			this.nextChatter = this.ctx.currentTime + ( this.ground ? 60 : 22 );
			if ( this.ground ) this.startRoom();
			else {

				this.startRotor( 'rotor' );
				this.startRotor( 'cabin' );

			}

		}

	}

	startRoom() {

		if ( this.active && this.samples.station && ! this.room ) this.room = this.play( 'station', 0.045 );

	}

	startRotor( name ) {

		if ( ! this.rotors[ name ] ) this.rotors[ name ] = name === 'cabin' ?
			this.play( name, 0.23, 0, 1, this.drive ) : this.play( name, 0.28 );

	}

	// A steady low rumble plus a brighter blade sound that rises in a bank.
	flight( aircraft, wind = 5 ) {

		if ( ! this.active || ! this.ctx ) return;
		const now = this.ctx.currentTime;
		if ( now < this.nextMix ) return;
		this.nextMix = now + 0.08;
		const bank = Math.min( 1, Math.abs( aircraft.bank || 0 ) );
		const firing = now < this.burstUntil;
		const duck = firing ? 0.36 : this.radio ? 0.48 : 1;
		const fade = firing ? 0.02 : this.radio ? 0.045 : 0.28;
		this.drive?.frequency.setTargetAtTime( 735 + 65 * bank, now, 0.65 );
		if ( bank > 0.7 && ! firing && ! this.radio && now > ( this.nextRattle ?? 0 ) ) {

			this.play( 'switch', 0.022, 0, 0.61 );
			this.play( 'switch', 0.012, 0.085, 0.78 );
			this.nextRattle = now + 9 + Math.random() * 6;

		}
		this.rotors.rotor?.level.setTargetAtTime( ( 0.28 + 0.045 * bank ) * duck, now, fade );
		this.rotors.rotor?.playbackRate?.setTargetAtTime( 0.94 + 0.045 * bank, now, 0.48 );
		this.rotors.cabin?.level.setTargetAtTime( ( 0.23 + 0.11 * bank + 0.006 * ( wind - 5 ) ) * duck, now, fade );
		this.rotors.cabin?.playbackRate.setTargetAtTime( 0.98 + 0.035 * bank, now, 0.65 );

	}

	setVolume( volume ) {

		this.volume = volume;
		if ( this.bus ) this.bus.gain.setTargetAtTime( volume, this.ctx.currentTime, 0.03 );

	}

	setChatterVolume( volume ) {

		this.chatterVolume = volume;
		this.sideBus?.gain.setTargetAtTime( volume, this.ctx.currentTime, 0.03 );
		if ( ! volume ) {

			this.background?.fadeOut();
			this.exchange = [];

		}

	}

	// Peak over the most recent audio window, scaled for the station's six bars.
	signal() {

		if ( ! this.active || ! this.meter || ! this.volume ) return 0;
		this.meter.getFloatTimeDomainData( this.wave );
		let peak = 0;
		for ( const value of this.wave ) peak = Math.max( peak, Math.abs( value ) );
		return Math.min( 6, Math.round( 6 + 2 * Math.log10( Math.max( 0.001, peak ) ) ) );

	}

	play( name, level, delay = 0, rate = 1, bus = this.bus ) {

		if ( ! this.active || ! this.samples[ name ] ) return;
		const ctx = this.ctx, source = ctx.createBufferSource(), gain = ctx.createGain();
		source.buffer = this.samples[ name ];
		source.loop = name === 'rotor' || name === 'cabin' || name === 'station';
		source.level = gain.gain;
		source.playbackRate.value = rate;
		gain.gain.value = level;
		gain.connect( bus );
		source.connect( gain );
		source.fadeOut = () => {

			gain.gain.setTargetAtTime( 0, ctx.currentTime, 0.009 );
			source.stop( ctx.currentTime + 0.045 );

		};
		this.sources.add( source );
		source.onended = () => {

			this.sources.delete( source );
			if ( this.radio === source ) this.radio = null;
			if ( this.background === source ) this.background = null;

		};
		source.start( ctx.currentTime + delay );
		return source;

	}

	voice( name ) {

		this.exchange = [];
		this.background?.fadeOut();
		this.radio?.fadeOut();
		this.radio = this.play( name, this.ground ? 0.24 : 0.44, 0, 1, this.receiver );
		if ( this.radio ) {

			const pause = this.ground ? 45 : 14 + Math.random() * 8;
			const after = this.ctx.currentTime + this.radio.buffer.duration + pause;
			this.nextChatter = Math.max( this.nextChatter, after );

		}

	}

	// A distant channel can break through during quiet gaps. It never occupies
	// the main radio or delays the controller's reply.
	idle() {

		if ( ! this.active || ! this.ctx || ! this.volume || ! this.chatterVolume || this.radio || this.background || this.ctx.currentTime < this.nextChatter ) return;
		if ( ! this.exchange.length ) {

			// Each exchange airs at most once during a sortie, even after a pause.
			if ( ! this.conversations.length ) return;
			const i = Math.floor( Math.random() * this.conversations.length );
			this.exchange = [ ...this.conversations.splice( i, 1 )[ 0 ] ];

		}
		const name = this.exchange.shift(), rate = 0.975 + Math.random() * 0.05;
		this.background = this.play( name, this.ground ? 0.075 : 0.16, 0, rate, this.sideBus );
		const gap = this.exchange.length ? 0.32 + Math.random() * 0.48 :
			this.ground ? 60 + Math.random() * 30 : 26 + Math.random() * 18;
		this.nextChatter = this.ctx.currentTime + ( this.background?.buffer.duration || 0 ) / rate + gap;

	}

	burst( count, interval ) {

		if ( ! count ) return;
		this.background?.fadeOut();
		this.exchange = [];
		this.burstUntil = ( this.ctx?.currentTime || 0 ) + count * interval + 0.35;
		this.nextChatter = Math.max( this.nextChatter, this.burstUntil + 12 );
		// The opening impact is distinct. Vary the following hits without changing the timing.
		this.play( 'cannon-0', 1.04, 0, 0.98 + Math.random() * 0.04 );
		let index = Math.floor( Math.random() * cannonRounds.length );
		for ( let i = 1; i < count; i ++ ) {

			this.play( cannonRounds[ index ], 0.96 + Math.random() * 0.08, i * interval, 0.965 + Math.random() * 0.07 );
			index = ( index + 1 + Math.floor( Math.random() * ( cannonRounds.length - 1 ) ) ) % cannonRounds.length;

		}
		this.play( 'cannon-stop', 0.49, ( count - 1 ) * interval + 0.082 );

	}

	missile() {

		this.voice( 'rifle' );
		this.play( 'launch', 0.34, 0.38 );

	}

}
