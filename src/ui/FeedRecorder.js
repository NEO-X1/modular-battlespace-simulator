const $ = id => document.getElementById( id );

export function highlights( previous, current ) {

	if ( ! previous ) return 'Start';
	if ( current.done > previous.done ) return 'Objective';
	if ( current.shots > previous.shots ) return 'Release';
	if ( current.rounds > previous.rounds ) return 'Burst';
	if ( current.impact !== previous.impact ) return 'Impact';
	if ( current.channel !== previous.channel ) return current.channel;
	if ( current.weather !== previous.weather ) return current.weather;
	return '';

}

// Capture just the game canvases and optionally the game mix. No desktop or microphone.
export class FeedRecorder {

	constructor( app, pauseGame, audio ) {

		this.app = app;
		this.audio = audio;
		this.button = $( 'recordFeed' );
		this.button.disabled = $( 'autoReplay' ).disabled = $( 'pauseRecord' ).disabled =
			! window.MediaRecorder?.isTypeSupported( 'video/webm' ) || ! HTMLCanvasElement.prototype.captureStream;
		if ( this.button.disabled ) $( 'recordNote' ).textContent = 'WebM recording unavailable on this device.';
		this.button.onclick = () => this.recorder ? this.stop() : this.start();
		$( 'pauseRecord' ).onclick = () => this.recorder ? this.stop() : this.start( true );
		const dialog = $( 'replay' ), video = $( 'replayVideo' );
		$( 'reviewFeed' ).onclick = $( 'reviewEnd' ).onclick = $( 'pauseReview' ).onclick = () => {

			if ( ! this.url || this.recorder ) return;
			this.resumeGame = app.active && ! app.paused && app.strike.mode !== 'debrief';
			if ( this.resumeGame ) pauseGame( true );
			app.keys.clear();
			video.src = $( 'saveFeed' ).href = this.url;
			$( 'replayTitle' ).textContent = app.platform.short + ' · ' + app.theatre.name + ' / MISSION REPLAY';
			$( 'saveFeed' ).download = [ app.platform.id, app.mission.theatre, app.mission.scenario ].join( '-' ) + '.webm';
			dialog.showModal();
			video.play().catch( () => {} );

		};
		const close = () => {

			video.pause();
			dialog.close();
			if ( this.resumeGame ) pauseGame( false );
			this.resumeGame = false;

		};
		$( 'closeReplay' ).onclick = close;
		dialog.oncancel = e => { e.preventDefault(); close(); };

	}

	start( withAudio = false ) {

		if ( this.recorder || this.button.disabled ) return;
		const canvas = document.createElement( 'canvas' );
		const source = this.app.engine.canvas;
		const scale = Math.min( 1, 1280 / source.width, 900 / source.height );
		canvas.width = Math.round( source.width * scale / 2 ) * 2;
		canvas.height = Math.round( source.height * scale / 2 ) * 2;
		this.context = canvas.getContext( '2d', { alpha: false } );
		const chunks = [];
		let bytes = 0;
		try {

			this.stream = canvas.captureStream( 20 );
			if ( withAudio && this.audio.output && this.audio.ctx?.createMediaStreamDestination ) {

				this.mix = this.audio.ctx.createMediaStreamDestination();
				this.audio.output.connect( this.mix );
				this.stream.addTrack( this.mix.stream.getAudioTracks()[ 0 ] );

			}
			this.elapsed = 0;
			this.since = performance.now();
			this.marks = [];
			this.previous = null;
			this.full = false;
			const recorder = this.recorder = new MediaRecorder( this.stream, { mimeType: 'video/webm', videoBitsPerSecond: 3200000 } );
			recorder.ondataavailable = e => {

				if ( ! e.data.size ) return;
				chunks.push( e.data );
				bytes += e.data.size;
				if ( bytes >= 128 * 1024 * 1024 ) {

					this.full = true;
					this.stop();

				}

			};
			recorder.onerror = () => this.failed = true;
			recorder.onstop = () => {

				if ( bytes && ! this.failed ) {

					if ( this.url ) URL.revokeObjectURL( this.url );
					this.url = URL.createObjectURL( new Blob( chunks, { type: recorder.mimeType } ) );
					this.setHighlights();
					$( 'replayNote' ).textContent = ( this.full ? 'Limit reached · ' : '' ) + ( this.mix ? 'Game audio' : 'Video only' ) + ' · Save before reloading';

				}
				this.finish( ! bytes || this.failed );

			};
			this.failed = false;
			this.next = 0;
			recorder.start( 1000 );
			if ( this.app.paused ) this.pause( true );
			this.button.textContent = 'STOP';
			this.button.title = 'Finish recording';
			this.button.setAttribute( 'aria-pressed', 'true' );
			$( 'pauseRecord' ).textContent = 'Stop recording';
			$( 'recordNote' ).textContent = 'Recording · Stop to review or download the clip.';
			$( 'pauseReview' ).disabled = $( 'reviewFeed' ).disabled = true;
			$( 'reviewEnd' ).hidden = true;
			document.body.classList.add( 'recording' );

		} catch {

			this.finish( true );

		}

	}

	setHighlights() {

		const nav = $( 'moments' ), video = $( 'replayVideo' );
		nav.replaceChildren();
		for ( const { seconds, label } of this.marks ) {

			const b = document.createElement( 'button' );
			b.type = 'button';
			b.textContent = Math.floor( seconds / 60 ) + ':' + String( Math.floor( seconds % 60 ) ).padStart( 2, '0' ) + ' ' + label;
			b.onclick = () => {

				nav.querySelector( '[aria-current]' )?.removeAttribute( 'aria-current' );
				b.setAttribute( 'aria-current', 'true' );
				video.currentTime = Math.max( 0, seconds - 1.5 );
				video.play().catch( () => {} );

			};
			nav.append( b );

		}

	}

	frame() {

		if ( this.recorder?.state !== 'recording' || performance.now() < this.next ) return;
		this.next = performance.now() + 49;
		const { strike, mode, pol, weather } = this.app;
		const current = {
			done: strike.objs.filter( o => o.done ).length, shots: strike.st.shots, rounds: strike.st.rounds,
			impact: strike.lastImpact, channel: mode === 'IR' ? ( pol ? 'BHOT' : 'WHOT' ) : 'EO', weather: weather.label,
		};
		const label = highlights( this.previous, current );
		this.previous = current;
		const seconds = ( this.elapsed + performance.now() - this.since ) / 1000;
		if ( label && ( label === 'Objective' || label !== this.marks.at( -1 )?.label || seconds - this.marks.at( -1 ).seconds > 3 ) ) {

			this.marks.push( { seconds, label } );

		}
		if ( this.lastSecond !== Math.floor( seconds ) ) {

			this.lastSecond = Math.floor( seconds );
			$( 'captureFlag' ).textContent = '● REC ' + Math.floor( seconds / 60 ) + ':' + String( this.lastSecond % 60 ).padStart( 2, '0' );

		}
		const c = this.context, { width, height } = c.canvas, source = this.app.engine.canvas;
		// Preserve the picture's aspect ratio when panels are resized mid-recording.
		const scale = Math.min( width / source.width, height / source.height );
		const w = source.width * scale, h = source.height * scale;
		c.clearRect( 0, 0, width, height );
		for ( const layer of [ source, this.app.hud.canvas ] ) c.drawImage( layer, ( width - w ) / 2, ( height - h ) / 2, w, h );

	}

	pause( on ) {

		if ( on && this.recorder?.state === 'recording' ) {

			this.elapsed += performance.now() - this.since;
			this.recorder.pause();

		} else if ( ! on && this.recorder?.state === 'paused' ) {

			this.since = performance.now();
			this.recorder.resume();

		}

	}

	stop() {

		if ( ! this.recorder || this.recorder.state === 'inactive' ) return;
		this.button.disabled = $( 'pauseRecord' ).disabled = true;
		this.recorder.stop();

	}

	finish( failure ) {

		if ( this.mix ) this.audio.output.disconnect( this.mix );
		this.mix = null;
		this.stream?.getTracks().forEach( track => track.stop() );
		this.recorder = this.stream = this.context = null;
		this.button.disabled = $( 'pauseRecord' ).disabled = false;
		this.button.textContent = failure ? 'REC FAILED' : 'REC';
		this.button.title = 'Record local video · replaces previous clip · 128 MiB limit';
		this.button.setAttribute( 'aria-pressed', 'false' );
		document.body.classList.remove( 'recording' );
		$( 'pauseRecord' ).textContent = 'Record replay';
		$( 'recordNote' ).textContent = failure ? 'Recording failed. Resume the sortie before stopping a recording.' :
			( this.full ? 'Limit reached. ' : '' ) + 'Review or save before recording again or loading another mission.';
		$( 'pauseReview' ).disabled = $( 'reviewFeed' ).disabled = ! this.url;
		$( 'reviewEnd' ).hidden = ! this.url;

	}

}
