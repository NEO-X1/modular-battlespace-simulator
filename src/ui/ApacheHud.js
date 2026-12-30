import { trackGate } from './TrackGate.js';
import { Vector3 } from '../engine/index.js';
import { SOFT_X } from './Tedac.js';

// The Apache's TADS video as the copilot-gunner sees it on the TEDAC (Tedac.js): monochrome video with green
// symbology (black-outlined), the soft keys' labels along the bottom edge above the four keys under the screen
// (SOFT_X), the symbology's brightness from the bezel's SYM rocker and DAY / NT knob.
//
//   top:           heading tape (aircraft heading in its box, the TADS line of sight's bearing as a caret on the
//                  scale), torque top left
//   left / right:  airspeed (kt) / altitude (ft) beside the reticle, as the pilot's flight symbology
//   top left:      sensor and field of view (FLIR W M N Z, DTV W N Z), polarity, image auto-tracker state
//   centre:        the TADS reticle (open centre); IAT gates (corner brackets) round a tracked vehicle
//   MSL:           the missile constraints box: the aircraft's nose +-20 deg; the reticle must be inside it for a
//                  Hellfire (dashed while it isn't); the pilot turns in when you fire outside it
//   lower centre:  the field of regard box: the turret's limits (+-120 deg, +30 / -60), the line of sight in
//                  it, the field of view
//   soft keys:     their labels at the very bottom, over the lines that lead to the keys
//   bottom (HAD):  sight, range and its source (L laser while lasing, A automatic), the weapon inhibit / status
//                  message, the weapon (MSL count and mode, GUN rounds and burst limit), missile time of flight
// The radio is not on the display: it is the cockpit's audio, shown as subtitles above the TEDAC (radioEl).

const R2D = 180 / Math.PI;
const GRN = '#78ef88', DIM = 'rgba(120,239,136,.72)', AMB = '#ffc640', FFC = '#7fd0ff';
const clamp = ( v, a, b ) => Math.max( a, Math.min( b, v ) );
const p3 = ( n ) => String( Math.round( ( n + 360 ) % 360 ) ).padStart( 3, '0' );
const _v = new Vector3();

export class ApacheHud {

	constructor( canvas, radioEl = null ) {

		this.canvas = canvas;
		this.c = canvas.getContext( '2d' );
		this.radioEl = radioEl;
		this.radioText = '';
		this.w = 1;
		this.h = 1;
		this.dpr = 1;
		this.camera = null;
		this.fireTop = 0;
		this.msgs = [];
		this.symbology = 'green';
		this.soft = []; // the four soft keys' labels
		this.sym = 1; // symbology brightness (SYM rocker)
		this.night = false; // DAY / NT: dimmer symbology at night
		this.trackNumbers = new WeakMap();
		this.lastNumber = 0;

	}

	resize( w, h, dpr ) {

		this.w = w;
		this.h = h;
		this.dpr = dpr;
		this.canvas.width = Math.round( w * dpr );
		this.canvas.height = Math.round( h * dpr );

	}

	say( who, text, t ) {

		this.msgs.push( { who, text, t } );
		if ( this.msgs.length > 6 ) this.msgs.shift();

	}

	// world -> CSS pixels on the display; on: in front and on it
	proj( x, y, z ) {

		const cam = this.camera;
		_v.set( x, y, z ).applyMatrix4( cam.matrixWorldInverse );
		const behind = _v.z > 0;
		_v.applyMatrix4( cam.projectionMatrix );
		return { x: ( _v.x * 0.5 + 0.5 ) * this.w, y: ( - _v.y * 0.5 + 0.5 ) * this.h, on: ! behind && Math.abs( _v.x ) < 1.05 && Math.abs( _v.y ) < 1.05, behind };

	}

	draw( st ) {

		const { c, w: W, h: H } = this;
		const S = st.sensor, AC = S.ac;
		c.setTransform( this.dpr, 0, 0, this.dpr, 0, 0 );
		c.clearRect( 0, 0, W, H );
		const symA = this.sym * ( this.night ? 0.55 : 1 );
		c.globalAlpha = ( st.active ? 1 : 0.55 ) * symA;
		const fs = clamp( Math.round( H * 0.029 ), 9, 19 ), lh = Math.round( fs * 1.32 );
		const face = '"B612 Mono", ui-monospace, Menlo, Consolas, monospace';
		const font = `400 ${ fs }px ${ face }`;
		const small = `400 ${ Math.max( 9, Math.round( fs * 0.89 ) ) }px ${ face }`;
		const pen = clamp( H / 450, 1.1, 1.55 );
		c.font = font;
		c.textBaseline = 'middle';
		c.lineJoin = 'round';
		const Tx = ( s, x, y, al = 'left', col = GRN, f = font ) => {

			c.font = f;
			c.textAlign = al;
			c.lineWidth = clamp( fs * 0.15, 1.6, 2.3 );
			c.strokeStyle = 'rgba(0,8,4,.86)';
			c.strokeText( s, x, y );
			c.fillStyle = col;
			c.fillText( s, x, y );

		};

		const Ln = ( pts, wd = 1.6, col = GRN, dash = null ) => {

			c.beginPath();
			for ( let i = 0; i < pts.length; i += 4 ) {

				c.moveTo( pts[ i ], pts[ i + 1 ] );
				c.lineTo( pts[ i + 2 ], pts[ i + 3 ] );

			}

			c.setLineDash( dash || [] );
			c.lineCap = 'butt';
			c.lineWidth = wd + 1.65;
			c.strokeStyle = 'rgba(0,8,4,.76)';
			c.stroke();
			c.lineWidth = wd;
			c.strokeStyle = col;
			c.stroke();
			c.setLineDash( [] );

		};

		const Rect = ( x, y, w, h, wd, col, dash ) => Ln( [ x, y, x + w, y, x + w, y, x + w, y + h, x + w, y + h, x, y + h, x, y + h, x, y ], wd, col, dash );
		const m = Math.max( 10, W * 0.05 ), cx = W / 2, cy = H / 2;
		const dx = S.spi.x - AC.pos.x, dz = S.spi.z - AC.pos.z, hor = Math.hypot( dx, dz );
		const slant = Math.hypot( hor, AC.alt - S.spiY );
		const brg = ( Math.atan2( dx, - dz ) * R2D + 360 ) % 360;
		const az = st.losAz ?? ( ( brg - AC.hdg + 540 ) % 360 - 180 ), el = - Math.atan2( AC.alt - S.spiY, hor ) * R2D;

		// ---- heading tape: the aircraft's heading in the box, the line of sight's bearing as a caret
		{

			const tw = W * 0.46, ty = Math.max( m * 0.9 + fs, 15 + fs * 1.35 ), span = 90, x0 = cx - tw / 2;
			const pts = [ x0, ty, x0 + tw, ty ];
			for ( let d = Math.ceil( ( AC.hdg - span / 2 ) / 10 ) * 10; d <= AC.hdg + span / 2; d += 10 ) {

				const x = cx + ( d - AC.hdg ) / span * tw, dd = ( ( d % 360 ) + 360 ) % 360;
				const major = dd % 30 === 0;
				pts.push( x, ty, x, ty - ( major ? 9 : 5 ) );
				if ( major && Math.abs( x - cx ) > fs * 1.8 ) Tx( { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[ dd ] ?? String( dd / 10 ), x, ty - 9 - fs * 0.7, 'center', GRN, small );

			}

			Ln( pts, pen );
			Rect( cx - fs * 1.7, ty - 9 - fs * 1.35, fs * 3.4, fs * 1.3, pen );
			Tx( p3( AC.hdg ), cx, ty - 9 - fs * 0.7, 'center' );
			// the TADS line of sight on the scale (pinned to the end with its offset beyond it)
			const lx = cx + clamp( az, - span / 2, span / 2 ) / span * tw;
			Ln( [ lx - 5, ty + 9, lx, ty + 3, lx, ty + 3, lx + 5, ty + 9 ], pen + 0.35 );

		}

		// ---- top left: torque, sensor, field of view, polarity, tracker
		{

			const y0 = m * 0.9 + fs * 0.2;
			Tx( `${ Math.round( st.torque ?? 62 ) }%`, m * 0.6 + fs * 2.6, y0, 'left' );
			const sensor = st.mode === 'IR' ? 'FLIR' : 'DTV';
			Tx( `${ sensor } ${ S.fovName() }`, m * 0.6 + fs * 2.6, y0 + lh * 2.4 );
			if ( st.mode === 'IR' ) Tx( st.pol ? 'BLK' : 'WHT', m * 0.6 + fs * 2.6, y0 + lh * 3.4 );
			const trk = S.manualOnly ? 'MANUAL' : S.track ? ( S.coasting ? 'IAT COAST' : 'IAT' ) : S.t - S.lostT < 2.5 ? 'IAT LOST' : S.t - S.noTrackT < 1.6 ? 'IAT NO TGT' : '';
			if ( trk ) Tx( trk, m * 0.6 + fs * 2.6, y0 + lh * 4.4, 'left', trk === 'IAT' || S.manualOnly ? GRN : AMB );
			if ( S.gimbalLimit ) Tx( 'TADS LIMIT', cx, H * 0.24, 'center', AMB );

		}

		// ---- top right: laser code, the pilot's phase
		{

			const y0 = m * 0.9 + fs * 0.2, xr = W - m * 0.6 - fs * 2.6;
			Tx( 'PRF A 1688', W - m * 0.6, y0, 'right', GRN, small );
			if ( st.phase === 'runin' ) Tx( 'INBOUND', xr, y0 + lh * 2.4, 'right' );
			else if ( st.phase === 'break' ) Tx( 'BREAK', xr, y0 + lh * 2.4, 'right' );

		}

		// ---- flight symbology: airspeed left, altitude right
		{

			const kt = Math.round( AC.speed * 1.944 + 2 * Math.sin( S.t * 0.3 ) );
			const ft = Math.round( ( AC.pos.y - S.spiY ) * 3.28084 / 10 ) * 10;
			Tx( String( kt ), cx - W * 0.3, cy, 'right' );
			Tx( String( ft ), cx + W * 0.3, cy, 'left' );

		}

		// Keep the same two digits if a vehicle reappears. The mission letter is separate.
		const inside = q => Math.abs( q.x - cx ) < cx - fs && Math.abs( q.y - cy ) < cy - fs;
		const track = S.track && trackGate( this, S );
		const gate = track && inside( track ) ? track : null;
		if ( S.track && ! this.trackNumbers.has( S.track ) ) {

			this.lastNumber = this.lastNumber % 99 + 1;
			this.trackNumbers.set( S.track, String( this.lastNumber ).padStart( 2, '0' ) );

		}
		const number = this.trackNumbers.get( S.track );
		const edgeBar = ( q, id, col ) => {

			const sign = q.behind ? -1 : 1;
			const dx = ( q.x - cx ) * sign, dy = ( q.y - cy ) * sign;
			const edge = Math.round( fs * 0.55 ) + 0.5, half = fs * 0.68;
			if ( Math.abs( dx ) * H > Math.abs( dy ) * W ) {

				const dir = Math.sign( dx ), x = dir > 0 ? W - edge : edge;
				const y = clamp( cy + dy * ( cx - edge ) / Math.abs( dx ), lh * 2, H - lh * 2 );
				Ln( [ x, y - half, x, y + half ], pen + 1.2, col );
				Tx( id, x - dir * fs * 0.55, y, dir > 0 ? 'right' : 'left', col, small );

			} else {

				const x = clamp( cx + dx * ( cy - edge ) / Math.max( 0.001, Math.abs( dy ) ), lh, W - lh );
				const y = dy > 0 ? H - edge : edge;
				Ln( [ x - half, y, x + half, y ], pen + 1.2, col );
				// Keep the heading and soft keys clear when the bar is directly above or below them.
				const labelY = dy > 0 ? H - lh * 1.85 : Math.max( m * 0.9 + fs, 15 + fs * 1.35 ) + lh * 0.95;
				Tx( id, x, labelY, 'center', col, small );

			}

		};
		if ( S.track && ! gate ) {

			const p = S.track.position;
			const predicted = S.coasting && this.proj( S.spiCmd.x - S.trackOffset.x, 0.9, S.spiCmd.z - S.trackOffset.z );
			edgeBar( predicted || this.proj( p.x, p.y + 0.9, p.z ), number, S.coasting ? AMB : GRN );

		}
		for ( const mp of st.markpoints || [] ) {

			const col = mp.ff ? FFC : GRN;
			if ( S.track && mp.ref === S.track && ! mp.approx ) {

				if ( gate && ! S.coasting ) {

					const right = gate.x - gate.w < fs * 2;
					const x = gate.x + ( right ? 1 : -1 ) * ( gate.w + fs * 0.45 );
					Tx( mp.id, x, Math.max( fs, gate.y - gate.h ), right ? 'left' : 'right', col, small );

				}
				continue;

			}
			const q = this.proj( mp.x, mp.y, mp.z );
			if ( q.on && inside( q ) ) {

				const s = clamp( fs * 0.36, 4, 7 ), x = q.x, y = Math.max( fs, q.y - s * 2 );
				Ln( [ x, y - s, x + s, y, x + s, y, x, y + s, x, y + s, x - s, y, x - s, y, x, y - s ], pen, col );
				const left = x > W - fs * 3;
				Tx( mp.id, x + ( left ? -1 : 1 ) * ( s + 4 ), y, left ? 'right' : 'left', col, small );

			} else edgeBar( q, mp.id, col );

		}

		// ---- the TADS reticle and the tracker's gates
		{

			const g = H * 0.032, a = H * 0.103, tip = clamp( H * 0.006, 2.5, 4 );
			const arms = [ cx - a, cy, cx - g, cy, cx + g, cy, cx + a, cy, cx, cy - a, cx, cy - g ];
			const labelY = gate && Math.min( H - fs, gate.y + gate.h + fs * 0.8 );
			// Leave a gap through the lower arm for the track number.
			if ( gate && Math.abs( gate.x - cx ) < fs && labelY > cy + g - fs && labelY < cy + a + fs ) {

				if ( labelY - fs * 0.65 > cy + g ) arms.push( cx, cy + g, cx, labelY - fs * 0.65 );
				if ( labelY + fs * 0.65 < cy + a ) arms.push( cx, labelY + fs * 0.65, cx, cy + a );

			} else arms.push( cx, cy + g, cx, cy + a );
			Ln( arms, pen );
			Ln( [ cx - tip, cy, cx + tip, cy, cx, cy - tip, cx, cy + tip ], pen );
			if ( gate ) {

				const col = S.coasting ? AMB : GRN;
				// A brief weight pulse leaves the track readable throughout an impact.
				const pulse = st.splash >= 0 && st.splash < 3 ? ( 1 - st.splash / 3 ) * Math.sin( st.splash * Math.PI * 4 ) ** 2 : 0;
				Ln( gate.lines, pen + 0.65 + pulse, col, S.coasting ? [ 4, 3 ] : null );
				Tx( number, gate.x, labelY, 'center', col, small );

			}

		}

		// ---- the missile constraints box: the nose +-20 deg, on the display's scale (40 deg = 30 % of its width)
		if ( st.wpnKind === 'MSL' ) {

			const k = W * 0.3 / 40, bw = 40 * k, bh = H * 0.2;
			const bx = clamp( cx - az * k, bw * 0.5 + 4, W - bw * 0.5 - 4 ), ok = Math.abs( az ) <= 20;
			Rect( bx - bw / 2, cy - bh / 2, bw, bh, pen, DIM, ok ? null : [ 7, 6 ] );

		}

		// ---- field of regard: the turret's limits, the nose cross, the line of sight, the field of view
		{

			const fw = W * 0.17, fh = fw * 90 / 240, fx = cx - fw / 2, fy = H - m * 0.9 - lh * 3.6 - fh;
			Rect( fx, fy, fw, fh, 1.2, DIM );
			const px = ( a ) => fx + ( a + 120 ) / 240 * fw, py = ( e ) => fy + ( 30 - e ) / 90 * fh;
			Ln( [ px( 0 ) - 4, py( 0 ), px( 0 ) + 4, py( 0 ), px( 0 ), py( 0 ) - 4, px( 0 ), py( 0 ) + 4 ], 1.2, DIM );
			const lx = px( clamp( az, - 120, 120 ) ), ly = py( clamp( el, - 60, 30 ) );
			const vw = Math.max( 3, S.fov / 240 * fw ), vh = Math.max( 3, S.fov * 0.75 / 90 * fh );
			Rect( lx - vw / 2, ly - vh / 2, vw, vh, 1.3 );

		}

		// ---- high action display: sight, range, inhibit / status, weapon, time of flight
		{

			const y = H - m * 0.9 - lh * 1.2;
			const lase = st.lasing ? 'L*' : 'A ';
			Tx( 'TADS', m * 0.6 + fs * 2.6, y );
			Tx( lase + String( Math.round( slant ) ).padStart( 4, '0' ), m * 0.6 + fs * 8.4, y );
			let msg = '', col = GRN;
			if ( st.rescue ) [ msg, col ] = [ 'RESCUE', FFC ];
			else if ( st.hold ) [ msg, col ] = [ 'HOLD FIRE', AMB ];
			else if ( st.confirm ) [ msg, col ] = [ st.ff > 0 && ! st.cde ? 'DANGER CLOSE' : 'CDE HIGH', AMB ];
			else if ( ! st.armed ) msg = 'SAFE';
			else if ( st.wpnKind === 'GUN' && Math.abs( az ) > 86 ) [ msg, col ] = [ 'GUN LIMITS', AMB ];
			else if ( st.wpnKind === 'MSL' && Math.abs( az ) > 20 ) [ msg, col ] = [ 'MSL CONSTRAINTS', AMB ];
			else if ( st.ff > 0 ) [ msg, col ] = [ 'DANGER CLOSE', AMB ];
			else if ( st.cde > 0 ) [ msg, col ] = [ `CDE ${ st.cde } CIV`, AMB ];
			if ( msg ) Tx( msg, cx, y - lh, 'center', col );
			const wpn = st.wpnKind === 'GUN' ? `GUN ${ st.rounds } BRST ${ st.burst }` : `MSL ${ st.missiles } SAL LOBL`;
			Tx( st.rescue ? 'RELAY' : wpn, W - m * 0.6 - fs * 2.6, y - ( st.tof !== null && st.tof !== undefined ? lh : 0 ), 'right' );
			if ( st.tof !== null && st.tof !== undefined ) Tx( `TOF=${ String( Math.max( 0, Math.ceil( st.tof ) ) ).padStart( 2, '0' ) }`, W - m * 0.6 - fs * 2.6, y, 'right' );
			Tx( st.armed ? 'ARM' : 'SAFE', m * 0.6 + fs * 2.6, y - lh );

		}

		// ---- the soft keys' labels, at the bottom edge over the keys under the screen
		SOFT_X.forEach( ( f, k ) => {

			if ( this.soft[ k ] ) Tx( this.soft[ k ], clamp( f * W, fs * 2.2, W - fs * 2.2 ), H - fs * 1.15, 'center', GRN, small );

		} );
		c.globalAlpha = 1;

		// ---- the radio: subtitles over the cockpit (it is audio, not on the display)
		if ( this.radioEl ) {

			const lines = this.msgs.filter( ( x ) => S.t - x.t < 12 ).slice( - 3 ).map( ( x ) => `${ x.who }: ${ x.text }` ).join( '\n' );
			if ( lines !== this.radioText ) {

				this.radioText = lines;
				this.radioEl.textContent = lines;

			}

		}

	}

}
