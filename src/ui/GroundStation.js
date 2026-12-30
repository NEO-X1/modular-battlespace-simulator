const $ = id => document.getElementById( id );
const rad = Math.PI / 180;
const pad = n => String( n ).padStart( 2, '0' );
const elapsed = t => pad( Math.floor( t / 60 ) ) + ':' + pad( Math.floor( t % 60 ) );

// Rasterize the loaded street network once. Heading-up rotates the same chart.
function chart( map, ac ) {

	const tile = document.createElement( 'canvas' );
	tile.width = tile.height = 640;
	const g = tile.getContext( '2d' );
	g.translate( 320, 320 );
	g.scale( 320 / ac.R, 320 / ac.R );
	g.translate( - ac.centre.x, - ac.centre.z );
	const roads = [ new Path2D(), new Path2D() ];
	for ( const road of map.roads ) {

		const path = roads[ road.width >= 10 ? 1 : 0 ];
		road.pts.forEach( ( [ x, z ], i ) => i ? path.lineTo( x, z ) : path.moveTo( x, z ) );

	}
	g.lineWidth = 16;
	g.strokeStyle = '#366062';
	g.stroke( roads[ 0 ] );
	g.lineWidth = 30;
	g.strokeStyle = '#83b4ae';
	g.stroke( roads[ 1 ] );
	return tile;

}

export class GroundStation {

	lastCall = new Map();
	alternateReport = false;

	constructor( app, audio, resize ) {

		this.app = app;
		this.audio = audio;
		this.headingUp = false;
		const dial = $( 'chartBright' );
		dial.oninput = () => {

			dial.parentElement.style.setProperty( '--dial', ( dial.value - 100 ) * 2.6 + 'deg' );
			$( 'orbitPlot' ).style.filter = 'brightness(' + dial.value + '%)';
			dial.setAttribute( 'aria-valuetext', dial.value + '%' );

		};
		dial.onwheel = e => {

			e.preventDefault();
			dial.value = Number( dial.value ) - Math.sign( e.deltaY ) * 5;
			dial.oninput();

		};
		const grip = $( 'railGrip' );
		const adjust = width => {

			this.railWidth = width;
			resize();

		};
		grip.onpointerdown = e => grip.setPointerCapture( e.pointerId );
		grip.onpointermove = e => {

			if ( grip.hasPointerCapture( e.pointerId ) ) adjust( window.innerWidth - e.clientX );

		};
		grip.ondblclick = () => adjust( null );
		grip.onkeydown = e => {

			if ( [ 'ArrowLeft', 'ArrowRight' ].includes( e.key ) ) {

				e.preventDefault();
				adjust( $( 'stationRail' ).offsetWidth + ( e.key === 'ArrowLeft' ? 12 : -12 ) );

			}

		};
		$( 'stationBright' ).oninput = e => {

			$( 'brightText' ).textContent = e.target.value + '%';
			$( 'view' ).style.setProperty( '--monitor', e.target.value / 100 );

		};
		this.icon = new Path2D( $( 'stationHeader' ).querySelector( 'path' ).getAttribute( 'd' ) );
		$( 'orientation' ).onclick = () => {

			this.headingUp = ! this.headingUp;
			$( 'orientation' ).setAttribute( 'aria-pressed', this.headingUp );
			$( 'orientation' ).textContent = this.headingUp ? 'HDG UP' : 'NORTH UP';
			this.plot( app.sensor.ac );

		};
		for ( const key of [ 'Level', 'Gain' ] ) {

			const input = $( 'station' + key );
			input.oninput = () => {

				app.sensorPost.params[ key.toLowerCase() ].value = Number( input.value ) / 100;
				this.sync();

			};

		}
		$( 'resetPicture' ).onclick = () => {

			app.sensorPost.params.level.value = 0;
			app.sensorPost.params.gain.value = 1;
			$( 'stationBright' ).value = 100;
			$( 'stationBright' ).dispatchEvent( new Event( 'input' ) );
			this.sync();

		};
		$( 'stationRail' ).addEventListener( 'click', event => {

			if ( event.detail ) event.target.closest( 'button' )?.blur();

		} );

	}

	layout( focused ) {

		const fits = window.innerWidth >= 1000 && window.innerHeight >= 630;
		this.visible = fits && ! focused;
		document.body.classList.toggle( 'station', this.visible );
		document.body.classList.toggle( 'videoOnly', fits && focused );
		const max = Math.min( 480, Math.floor( window.innerWidth * 0.35 ) );
		if ( this.railWidth ) document.body.style.setProperty( '--rail', Math.max( 258, Math.min( max, this.railWidth ) ) + 'px' );
		else document.body.style.removeProperty( '--rail' );
		const grip = $( 'railGrip' );
		grip.setAttribute( 'aria-valuemin', 258 );
		grip.setAttribute( 'aria-valuemax', max );
		grip.setAttribute( 'aria-valuenow', $( 'stationRail' ).offsetWidth );
		const task = $( 'stationTask' ), box = $( 'dispatch' );
		if ( this.visible && box.parentNode !== task ) task.append( box );
		if ( ! this.visible && box.parentNode === task ) $( 'controls' ).before( box );
		if ( this.app.hud ) this.app.hud.station = this.visible;
		this.nextDraw = 0;

	}

	sync() {

		if ( ! this.visible ) return;
		const app = this.app, p = app.sensorPost.params, ir = app.mode === 'IR';
		$( 'stationArea' ).textContent = app.theatre.name + ' / ' + app.platform.pod;
		$( 'hudColor' ).textContent = app.hud.symbology.toUpperCase();
		$( 'imageTitle' ).textContent = ir ? 'IR picture' : 'EO · AUTO';
		$( 'stationLevel' ).disabled = $( 'stationGain' ).disabled = ! ir;
		const level = Math.round( p.level.value * 100 );
		$( 'stationLevel' ).value = level;
		$( 'stationGain' ).value = Math.round( p.gain.value * 100 );
		$( 'levelText' ).textContent = ir ? ( level > 0 ? '+' : '' ) + level : '—';
		$( 'gainText' ).textContent = ir ? p.gain.value.toFixed( 2 ) : '—';
		$( 'stationMute' ).textContent = this.audio.volume ? 'MUTE' : 'UNMUTE';
		$( 'stationMute' ).setAttribute( 'aria-pressed', ! this.audio.volume );

	}

	// Only speak explicit mission events. Drop overlapping reports instead of replaying them later.
	call( event ) {

		const audio = this.audio;
		if ( this.app.strike.mode !== 'play' || ! audio.active || ! audio.volume ) return;
		const now = audio.ctx.currentTime;
		const warning = event === 'friendly' || event === 'civ';
		if ( audio.radio && ! warning ) return;
		const cooldown = event === 'deny' ? 25 : event === 'rifle' ? 3 : 6;
		if ( now - ( this.lastCall.get( event ) ?? - Infinity ) < cooldown ) return;
		const clip = event === 'confirmed' && this.alternateReport ? 'destroyed' : event;
		if ( ! audio.samples[ clip ] ) return;
		audio.voice( clip );
		this.lastCall.set( event, now );
		if ( event === 'confirmed' ) this.alternateReport = ! this.alternateReport;

	}

	update( { sensor, mission, airC, windSpeed, weather } ) {

		const audio = this.audio, ac = sensor.ac;
		audio.idle();
		if ( ! this.visible ) return;

		$( 'stationClock' ).textContent = 'T+ ' + elapsed( mission );
		$( 'stationWeather' ).textContent = weather.toUpperCase() + ' · ' + Math.round( airC ) + '°C · ' + Math.round( windSpeed * 1.944 ) + ' KT';
		$( 'stationAlt' ).textContent = Math.round( ac.alt * 3.28084 ).toLocaleString( 'en-US' );
		$( 'stationSpeed' ).textContent = Math.round( ac.speed * 1.944 );
		$( 'stationHdg' ).textContent = String( Math.round( ac.hdg ) % 360 ).padStart( 3, '0' );
		if ( this.app.glitch > 0 ) this.fadeUntil = sensor.t + 0.7;
		const fade = sensor.t < this.fadeUntil;
		$( 'linkStatus' ).textContent = fade ? 'LINK FADE' : 'DOWNLINK';
		$( 'linkStatus' ).classList.toggle( 'interrupted', fade );
		$( 'stationRx' ).textContent = this.audio.volume ? 'RX' : 'OFF';
		$( 'stationRx' ).classList.toggle( 'receiving', !! ( audio.volume && ( audio.radio || audio.background ) ) );
		$( 'stationMeter' ).style.setProperty( '--signal', audio.signal() * 5 + 'px' );
		this.messages( this.app.hud.msgs, this.app.strike.startT );
		this.plot( ac );

	}

	messages( entries, start ) {

		if ( this.latest === entries.at( - 1 ) ) return;
		const log = $( 'stationMessages' );
		const offset = log.scrollTop, height = log.scrollHeight;
		log.replaceChildren();
		for ( const { who, text, t } of entries ) {

			const row = document.createElement( 'p' ), sender = document.createElement( 'b' ), time = document.createElement( 'time' );
			time.textContent = elapsed( Math.max( 0, t - start ) );
			sender.textContent = who;
			row.append( time, sender, text );
			log.prepend( row );

		}
		if ( offset ) log.scrollTop = offset + log.scrollHeight - height;
		this.latest = entries.at( - 1 );

	}

	plot( ac ) {

		const canvas = $( 'orbitPlot' ), g = canvas.getContext( '2d' );
		const w = canvas.clientWidth, h = canvas.clientHeight;
		if ( ! w || ! h ) return;
		if ( canvas.width !== 2 * w ) canvas.width = 2 * w;
		if ( canvas.height !== 2 * h ) canvas.height = 2 * h;
		const r = Math.min( w, h ) / 2 - 15;
		const hdg = ac.hdg * rad, turn = this.headingUp ? - hdg : 0;
		this.chart ??= chart( this.app.city.map, ac );
		g.setTransform( 2, 0, 0, 2, w, h );
		g.clearRect( - w / 2, - h / 2, w, h );
		g.save();
		g.rotate( turn );
		g.beginPath();
		for ( let i = - 12; i <= 12; i ++ ) {

			const v = i * r / 3;
			g.moveTo( v, - w ); g.lineTo( v, w );
			g.moveTo( - w, v ); g.lineTo( w, v );

		}
		g.strokeStyle = '#152d33';
		g.stroke();
		g.drawImage( this.chart, - r, - r, 2 * r, 2 * r );
		g.strokeStyle = '#518184';
		g.beginPath();
		g.arc( 0, 0, r, 0, 2 * Math.PI );
		g.setLineDash( [ 3, 3 ] );
		g.stroke();
		g.setLineDash( [] );
		g.lineWidth = 2;
		g.strokeStyle = '#79d9d1';
		g.beginPath();
		g.arc( 0, 0, r, ac.ang - 0.85, ac.ang );
		g.stroke();
		g.translate( ( ac.pos.x - ac.centre.x ) * r / ac.R, ( ac.pos.z - ac.centre.z ) * r / ac.R );
		g.rotate( hdg );
		g.scale( 0.45, 0.55 );
		g.translate( - 26, - 15 );
		g.fillStyle = '#d1ffdc';
		g.fill( this.icon );
		g.restore();
		g.fillStyle = '#91bdc0';
		g.font = '10px monospace';
		g.fillText( 'N', - w / 2 + 11, - h / 2 + 14 );
		g.save();
		g.translate( - w / 2 + 14, - h / 2 + 26 );
		g.rotate( turn );
		g.beginPath();
		g.moveTo( 0, - 8 ); g.lineTo( 4, 5 ); g.lineTo( 0, 2 ); g.lineTo( - 4, 5 );
		g.fill();
		g.restore();
		g.fillText( '2 KM', 8 - w / 2, h / 2 - 13 );
		g.fillRect( 8 - w / 2, h / 2 - 9, r * 2000 / ac.R, 1 );
		const weather = this.app.weather;
		g.textAlign = 'right';
		g.fillStyle = weather.obscurity > 0.4 ? '#ffd487' : '#91bdc0';
		g.fillText( weather.label.toUpperCase(), w / 2 - 9, h / 2 - 22 );
		g.fillText( Math.round( weather.wind * 1.944 ) + ' KT', w / 2 - 9, h / 2 - 9 );
		g.textAlign = 'left';

	}

}
