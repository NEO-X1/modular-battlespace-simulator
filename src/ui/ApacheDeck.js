import { bankAngle } from './Windshield.js';

// Coordinates on the 1672 x 941 cockpit plate. Instrument glass and buttons
// share a parent so zooming the panel keeps the hit areas on the hardware.
const green = '#abff82', amber = '#ffbf54', cyan = '#89e9ee';
const D2R = Math.PI / 180;

// Small head displacement relative to the instrument panel, measured in CSS pixels.
export function cabinPose( ac, t, jolt, firing, sun ) {

	const yaw = ac.hdg * D2R, bank = ac.bank || 0;
	const side = sun.x * Math.cos( yaw ) + sun.z * Math.sin( yaw );
	const front = sun.x * Math.sin( yaw ) - sun.z * Math.cos( yaw );
	const daylight = Math.min( 1, Math.max( 0, ( sun.y + 0.04 ) * 5 ) );
	const load = 0.18 + 0.18 * Math.abs( bank ) + Math.min( 0.45, jolt * 2 ) + ( firing ? 0.38 : 0 );
	return {
		x: -bank * 2.8 + 0.38 * Math.sin( 1.35 * t ) + load * Math.sin( t * 36.7 ),
		y: 0.42 * Math.sin( 1.82 * t ) + load * ( Math.cos( t * 39 ) + 0.46 * Math.sin( t * 73 ) ),
		sunX: 50 + side * 53 - bank * 9,
		strength: daylight * ( 0.32 + 0.48 * Math.max( 0, front ) + 0.19 * Math.abs( side ) ),
	};

}

function place( el, x, y, w, h ) {

	Object.assign( el.style, { left: x / 16.72 + '%', top: y / 9.41 + '%', width: w / 16.72 + '%', height: h / 9.41 + '%' } );
	return el;

}

function label( c, text, x, y, size = 15, color = green, align = 'center' ) {

	c.fillStyle = color;
	c.font = 'bold ' + size + 'px Consolas, monospace';
	c.textAlign = align;
	c.fillText( text, x, y );

}

function line( c, x, y, a, b, color = green, width = 1 ) {

	c.strokeStyle = color;
	c.lineWidth = width;
	c.beginPath();
	c.moveTo( x, y );
	c.lineTo( a, b );
	c.stroke();

}

function ring( c, x, y, radius, color, width = 1, fraction = 2 ) {

	c.strokeStyle = color;
	c.lineWidth = width;
	c.beginPath();
	c.arc( x, y, radius, Math.PI, Math.PI * ( 1 + fraction ) );
	c.stroke();

}

function roads( map ) {

	const paths = [ new Path2D(), new Path2D() ];
	for ( const road of map.roads ) {

		const p = paths[ road.width >= 10 ? 1 : 0 ];
		road.pts.forEach( ( [ x, z ], i ) => i ? p.lineTo( x, z ) : p.moveTo( x, z ) );

	}
	return paths;

}

export class ApacheDeck {

	constructor( app, actions ) {

		this.app = app;
		this.actions = actions;
		this.range = 3;
		this.north = true;
		this.nav = 'MAP';
		this.system = 'ENG';
		this.layer = document.getElementById( 'instruments' );
		this.panel = document.getElementById( 'app' ).style;
		this.reduceMotion = window.matchMedia( '(prefers-reduced-motion: reduce)' );
		this.left = this.display( 110, 349, 'Navigation' );
		this.right = this.display( 1282, 348, 'Systems' );
		this.key( 108, 749, 'Switch daylight / infrared', actions.mode, 56, 80 );
		this.key( 302, 747, 'Change infrared polarity', actions.pol, 48, 72 );
		this.missile = this.key( 300, 268, 'Select missile', () => actions.weapon( 0 ), 30, 30 );
		this.gun = this.key( 334, 268, 'Select gun', () => actions.weapon( 1 ), 30, 30 );
		this.caution = this.key( 173, 253, 'Acknowledge master caution', () => this.caution.classList.add( 'unlit' ), 57, 38 );
		place( document.getElementById( 'attitude' ), 384.5, 209.5, 76, 76 );
		this.horizon = document.getElementById( 'attitudeHorizon' );
		this.key( 421, 246, 'Attitude indicator · show flight page', () => this.nav = 'FLT', 94, 92 );
		this.alt = place( document.createElement( 'span' ), 1224, 258, 61, 21 );
		this.alt.className = 'altitude';
		this.layer.append( this.alt );
		this.key( 1250, 245, 'Show flight page', () => this.nav = 'FLT', 100, 100 );
		this.left.cycle = () => this.nav = this.nav === 'MAP' ? 'FLT' : 'MAP';
		this.left.screen.onwheel = e => { e.preventDefault(); this.zoom( Math.sign( e.deltaY ) ); };
		this.right.cycle = () => this.system = { ENG: 'WPN', WPN: 'COM', COM: 'ENG' }[ this.system ];
		this.keys( this.left, [
			[ 'MAP', 'Moving map', () => this.nav = 'MAP' ],
			[ 'FLT', 'Flight instruments', () => this.nav = 'FLT' ],
			[ 'N/H', 'North up / heading up', () => { this.north = ! this.north; this.nav = 'MAP'; } ],
			[ '−', 'Zoom map out', () => this.zoom( 1 ) ],
			[ '+', 'Zoom map in', () => this.zoom( -1 ) ],
			[ 'Z', 'Enlarge center screen (Z)', actions.focus ],
		], [
			[ 'IR', 'Switch sensor', actions.mode ], [ 'POL', 'Change polarity', actions.pol ],
			[ '−', 'Widen field of view', actions.out ], [ '+', 'Narrow field of view', actions.in ],
			[ 'TRK', 'Toggle tracking', actions.track ], [ 'CUE', 'Cue sensor', actions.cue ],
		] );
		this.keys( this.right, [
			[ 'ENG', 'Engine display', () => this.system = 'ENG' ],
			[ 'WPN', 'Stores and weapon status', () => this.system = 'WPN' ],
			[ 'COM', 'Radio status', () => this.system = 'COM' ],
			[ '−', 'Volume down', () => actions.volume( -10 ) ],
			[ '+', 'Volume up', () => actions.volume( 10 ) ],
			[ 'PTT', 'Request permission (V)', actions.request ],
		], [
			[ 'MSL', 'Select missile', () => actions.weapon( 0 ) ], [ 'GUN', 'Select gun', () => actions.weapon( 1 ) ],
			[ 'BST', 'Cycle burst (B)', actions.burst ], [ 'RUN', 'Turn in (R)', actions.run ],
			[ 'VOL', 'Mute / restore sound', () => actions.volume( 0 ) ], [ 'MNU', 'Pause', actions.menu ],
		] );

	}

	key( x, y, title, action, w = 38, h = 38 ) {

		const b = place( document.createElement( 'button' ), x - w / 2, y - h / 2, w, h );
		b.type = 'button';
		b.title = title;
		b.setAttribute( 'aria-label', title );
		b.onclick = action;
		this.layer.append( b );
		return b;

	}

	display( x, y, name ) {

		const screen = this.key( x + 143, y + 139, name + ' display • click to change page', null, 286, 278 );
		screen.className = 'glass';
		const cv = document.createElement( 'canvas' );
		cv.width = 572;
		cv.height = 556;
		const c = cv.getContext( '2d' );
		c.scale( 2, 2 );
		screen.append( cv );
		const knob = x < 500 ? 457 : 1221;
		const adjust = ( prop, step ) => {

			const value = Math.max( 0.4, Math.min( 1.6, Number( screen.style.getPropertyValue( prop ) || 1 ) + step ) );
			screen.style.setProperty( prop, value );

		};
		for ( const [ cy, prop ] of [ [ 395, '--brightness' ], [ 470, '--contrast' ] ] ) {

			const b = this.key( knob, cy, name + ' ' + prop.slice( 2 ) + ' • scroll or click, Shift to decrease', e => adjust( prop, e.shiftKey ? -0.1 : 0.1 ), 52, 52 );
			b.onwheel = e => { e.preventDefault(); adjust( prop, e.deltaY < 0 ? 0.1 : -0.1 ); };

		}
		this.key( knob, 576, name + ' day / night', () => screen.classList.toggle( 'dim' ), 54, 79 );
		return { x, screen, c };

	}

	keys( display, top, bottom ) {

		display.rows = [ top, bottom ];
		display.screen.onclick = e => {

			// Touch the top and bottom labels directly or use the bezel buttons.
			const rect = display.screen.getBoundingClientRect();
			const y = ( e.clientY - rect.top ) / rect.height;
			if ( ! e.detail || ( y > 0.12 && y < 0.88 ) ) return display.cycle();
			const x = ( e.clientX - rect.left ) / rect.width * 286;
			const i = Math.max( 0, Math.min( 5, Math.round( ( x - 35 ) / 42 ) ) );
			display.rows[ y < 0.5 ? 0 : 1 ][ i ][ 2 ]();

		};
		display.rows.forEach( ( row, j ) => row.forEach( ( [ key, title, action ], i ) => {

			const button = this.key( display.x + 35 + 42 * i, j ? 647 : 329, title, action );
			if ( key === 'TRK' ) this.trackKey = button;

		} ) );

	}

	zoom( step ) {

		this.range = Math.max( 1, Math.min( 6, this.range + step ) );
		this.nav = 'MAP';

	}

	frame( display, page ) {

		const c = display.c;
		c.fillStyle = '#071307';
		c.fillRect( 0, 0, 286, 278 );
		for ( const y of [ 27, 251 ] ) line( c, 6, y, 280, y, '#598d48' );
		display.rows.forEach( ( row, j ) => row.forEach( ( [ key ], i ) => {

			const x = 35 + 42 * i, y = j ? 270 : 20;
			if ( key === page ) {

				c.fillStyle = green;
				c.fillRect( x - 19, y - 15, 38, 19 );

			}
			if ( key === 'TRK' && this.trackKey.disabled ) label( c, 'MAN', x, y, 16, amber );
			else label( c, key, x, y, 16, key === page ? '#081609' : green );

		} ) );
		return c;

	}

	drawMap( c, S ) {

		const ac = S.ac, scale = 94 / ( this.range * 1000 );
		this.paths ??= roads( this.app.city.map );
		c.save();
		c.beginPath();
		c.rect( 2, 29, 282, 220 );
		c.clip();
		c.translate( 143, 139 );
		if ( ! this.north ) c.rotate( -ac.hdg * D2R );
		c.save();
		c.scale( scale, scale );
		c.translate( -ac.pos.x, -ac.pos.z );
		this.paths.forEach( ( p, i ) => {

			c.strokeStyle = i ? '#467c42' : '#1c411e';
			c.lineWidth = ( i ? 1.7 : 1 ) / scale;
			c.stroke( p );

		} );
		c.restore();
		ring( c, 0, 0, 94, '#83bd65', 1.5 );
		ring( c, 0, 0, 47, '#4a7445' );
		for ( let i = 0; i < 36; i ++ ) {

			line( c, 0, -94, 0, i % 3 ? -89 : -85 );
			c.rotate( Math.PI / 18 );

		}
		const north = this.north ? 0 : -ac.hdg * D2R;
		c.save();
		c.rotate( -north );
		label( c, 'N', Math.sin( north ) * 101, 6 - Math.cos( north ) * 101, 17, cyan );
		c.restore();
		const dx = ( S.spi.x - ac.pos.x ) * scale, dz = ( S.spi.z - ac.pos.z ) * scale;
		line( c, 0, 0, dx, dz, cyan, 1.6 );
		c.strokeStyle = cyan;
		c.strokeRect( dx - 5, dz - 5, 10, 10 );
		c.rotate( ac.hdg * D2R );
		for ( const sign of [ -1, 1 ] ) line( c, 0, -13, sign * 9, 10, green, 3 );
		c.restore();
		label( c, this.north ? 'N UP' : 'H UP', 9, 48, 15, green, 'left' );
		label( c, this.range + ' KM', 277, 48, 15, green, 'right' );
		label( c, 'HDG ' + Math.round( ac.hdg ) % 360, 9, 243, 15, green, 'left' );
		label( c, ac.phase.toUpperCase(), 278, 243, 15, cyan, 'right' );

	}

	drawEngines( c, S, torque ) {

		// Decorative rotor gauges follow the same simulated load as the HUD.
		for ( const [ i, title ] of [ 'ENG 1', 'ENG 2' ].entries() ) {

			const x = 76 + i * 134;
			label( c, title, x, 52, 17 );
			for ( const [ j, [ tag, value ] ] of [ [ 'TQ', torque ], [ 'NP', 100 ], [ 'NG', 87 + torque * 0.13 ] ].entries() ) {

				const y = 101 + 66 * j;
				const n = Math.round( value + 0.6 * Math.sin( S.t + i + j ) );
				ring( c, x, y, 37, '#284026', 7, 1 );
				ring( c, x, y, 37, green, 7, n / 110 );
				const needle = Math.PI * ( 1 + n / 110 );
				line( c, x + 26 * Math.cos( needle ), y + 26 * Math.sin( needle ),
					x + 42 * Math.cos( needle ), y + 42 * Math.sin( needle ), '#edffe2', 2 );
				line( c, x + 37, y - 3, x + 37, y + 2, amber, 8 );
				label( c, tag, x, y - 14, 13 );
				label( c, n + '%', x, y + 5, 18 );

			}

		}

	}

	updateCabin( sensor, sun, jolt ) {

		const audio = this.app.comms.audio;
		const pose = cabinPose( sensor.ac, sensor.t, jolt, audio.ctx?.currentTime < audio.burstUntil, sun );
		const turbulence = Math.max( 0, this.app.weather.wind - 5 ) * 0.1;
		pose.x += turbulence * Math.sin( sensor.t * 2.7 );
		pose.y += turbulence * ( Math.sin( sensor.t * 4.2 ) + 0.4 * Math.sin( sensor.t * 9.1 ) );
		pose.strength *= 1 - 0.7 * this.app.weather.obscurity;
		this.panel.setProperty( '--head', this.reduceMotion.matches ? 'none' : pose.x.toFixed( 2 ) + 'px ' + pose.y.toFixed( 2 ) + 'px' );
		if ( sensor.t >= ( this.nextLight || 0 ) ) {

			this.nextLight = sensor.t + 0.08;
			this.panel.setProperty( '--sun-x', pose.sunX.toFixed( 1 ) + '%' );
			this.panel.setProperty( '--sun-power', pose.strength.toFixed( 3 ) );

		}

	}

	updateAttitude( ac ) {

		// The aircraft symbol stays level in the panel as the horizon rolls behind it.
		const angle = ( - bankAngle( ac ) / D2R ).toFixed( 2 );
		if ( angle === this.lastBank ) return;
		this.lastBank = angle;
		this.horizon.setAttribute( 'transform', `rotate(${ angle })` );

	}

	update( st ) {

		const { sensor: S, sensor: { ac } } = st;
		const K = this.app.strike;
		this.missile.classList.toggle( 'unlit', st.wpnKind !== 'MSL' );
		this.gun.classList.toggle( 'unlit', st.wpnKind !== 'GUN' );
		if ( st.hold && ! this.hold ) this.caution.classList.remove( 'unlit' );
		this.hold = st.hold;
		const c = this.frame( this.left, this.nav ), d = this.frame( this.right, this.system );
		const rows = ( ctx, title, data ) => {

			label( ctx, title, 143, 57, 19, cyan );
			data.forEach( ( [ key, value, col ], i ) => {

				const y = 92 + i * 34;
				label( ctx, key, 16, y, 17, green, 'left' );
				label( ctx, value, 270, y, 18, col, 'right' );

			} );

		};
		const ft = Math.round( ac.pos.y * 3.28084 );
		this.alt.textContent = String( ft ).padStart( 5, '0' );
		if ( this.nav === 'MAP' ) this.drawMap( c, S );
		else rows( c, st.weather.toUpperCase() + ' · ' + Math.round( st.windSpeed * 1.944 ) + ' KT WIND', [ [ 'HDG', Math.round( ac.hdg ) % 360 + '°' ], [ 'ALT', ft + ' FT' ],
			[ 'IAS', Math.round( ac.speed * 1.944 ) + ' KT' ], [ 'PHASE', ac.phase.toUpperCase() ], [ 'TQ', Math.round( st.torque ) + '%' ] ] );
		if ( this.system === 'ENG' ) this.drawEngines( d, S, st.torque );
		else if ( this.system === 'WPN' ) rows( d, 'STORES', [ [ 'SELECT', st.wpnKind, amber ], [ 'MSL', st.missiles ],
			[ 'GUN', st.rounds ], [ 'BURST', st.burst ], [ 'SENSOR', st.mode ] ] );
		else if ( K.rescue ) rows( d, 'RESCUE', [ [ 'NET', 'CLINIC' ], [ 'VAN', K.rescue.current.id ], [ 'BATTERY', Math.ceil( K.rescue.remaining ) + ' S' ],
			[ 'LINK', K.rescue.finished ? 'END' : K.rescue.phase.toUpperCase(), amber ], [ 'CUE', 'PTT / V' ] ] );
		else rows( d, 'RADIO', [ [ 'CREW', 'SABER 26' ], [ 'NET', 'HAMMER' ], [ 'VOLUME', Math.round( this.app.comms.audio.volume * 100 ) + '%' ],
			[ 'STATUS', this.app.comms.pending ? 'CALLING' : K.mode !== 'play' || ! K.active() ? 'IDLE' : st.hold ? 'HOLD' : 'CLEARED', amber ], [ 'REQUEST', 'PTT / V' ] ] );

	}

}

