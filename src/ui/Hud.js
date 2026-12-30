import { drawSpot, gateVisible, trackGate } from './TrackGate.js';
import { Vector3 } from '../engine/index.js';
import { DEFAULT_THEATRE, THEATRES } from '../data/Theatres.js';

// MTS-B symbology on a 2D canvas over the sensor feed (ported from reaper-ir-strike.html): mode and
// field of view, aircraft telemetry, UTC time, laser status, north arrow, radio messages, markpoints
// with off-screen pointers, the crosshair with its tick marks and the track gate, time to impact,
// target / aircraft coordinates (MGRS, lat-long), slant range, gimbal azimuth / elevation scales,
// the collateral damage warning.

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
let INK = '#eef0ec';
const AMB = '#ffb03a';
// symbology colours (the operator's choice; real feeds differ by sensor and ground station)
export const SYMBOLOGY = { white: '#eef0ec', green: '#62ff74', cyan: '#3dd2de' };
const MON = [ 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC' ];
const p2 = ( n ) => String( n ).padStart( 2, '0' ), p3 = ( n ) => String( Math.round( n ) % 360 ).padStart( 3, '0' );
const fmt = ( n ) => Math.round( n ).toLocaleString( 'en-US' );
const clamp = ( v, a, b ) => v < a ? a : v > b ? b : v;
const ease = ( t ) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * ( 3 - 2 * t );

// World origin and ground elevation, updated when the selected map loads.
const origin = THEATRES[ DEFAULT_THEATRE ];
export const GEO = { lat0: origin.lat, lon0: origin.lon, elevFt: origin.elevFt };

export function mgrs( lat, lon ) {

	const zone = Math.floor( ( lon + 180 ) / 6 ) + 1, a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * ( 2 - f ), ep2 = e2 / ( 1 - e2 );
	const L0 = ( ( zone - 1 ) * 6 - 177 ) * D2R, ph = lat * D2R, sn = Math.sin( ph ), cs = Math.cos( ph ), tn = Math.tan( ph );
	const N = a / Math.sqrt( 1 - e2 * sn * sn ), T = tn * tn, C = ep2 * cs * cs, A = cs * ( lon * D2R - L0 );
	const M = a * ( ( 1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256 ) * ph - ( 3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024 ) * Math.sin( 2 * ph ) + ( 15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024 ) * Math.sin( 4 * ph ) - ( 35 * e2 * e2 * e2 / 3072 ) * Math.sin( 6 * ph ) );
	const E = k0 * N * ( A + ( 1 - T + C ) * A ** 3 / 6 + ( 5 - 18 * T + T * T + 72 * C - 58 * ep2 ) * A ** 5 / 120 ) + 500000;
	let No = k0 * ( M + N * tn * ( A * A / 2 + ( 5 - T + 9 * C + 4 * C * C ) * A ** 4 / 24 + ( 61 - 58 * T + T * T + 600 * C - 330 * ep2 ) * A ** 6 / 720 ) );
	if ( lat < 0 ) No += 1e7;
	const band = 'CDEFGHJKLMNPQRSTUVWX'[ Math.floor( ( lat + 80 ) / 8 ) ];
	const col = [ 'ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ' ][ ( zone - 1 ) % 3 ][ Math.floor( E / 1e5 ) - 1 ];
	const row = 'ABCDEFGHJKLMNPQRSTUV'[ ( Math.floor( No / 1e5 ) + ( zone % 2 === 0 ? 5 : 0 ) ) % 20 ];
	const p5 = ( v ) => String( Math.floor( v % 1e5 ) ).padStart( 5, '0' );
	return `${ zone }${ band } ${ col }${ row } ${ p5( E ) } ${ p5( No ) }`;

}

function dm( v, pos, neg ) {

	const h = v >= 0 ? pos : neg;
	v = Math.abs( v );
	const d = Math.floor( v );
	const m = ( v - d ) * 60;
	return `${ h }${ d }°${ m.toFixed( 3 ).padStart( 6, '0' ) }'`;

}

export const latLon = ( x, z ) => ( { lat: GEO.lat0 - z / 111320, lon: GEO.lon0 + x / ( 111320 * Math.cos( GEO.lat0 * D2R ) ) } );

const _v = new Vector3();

export class Hud {

	constructor( canvas ) {

		this.canvas = canvas;
		this.c = canvas.getContext( '2d' );
		this.w = 1;
		this.h = 1;
		this.dpr = 1;
		this.camera = null;
		this.fireTop = 0;
		this.msgs = [];
		this.symbology = 'white';
		try {

			this.symbology = localStorage.getItem( 'mq9.symbology' ) || 'white';

		} catch { /* storage unavailable */ }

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
		if ( this.msgs.length > 30 ) this.msgs.shift();

	}

	// world -> CSS pixels; on: in front and on screen
	proj( x, y, z ) {

		const cam = this.camera;
		_v.set( x, y, z ).applyMatrix4( cam.matrixWorldInverse );
		const behind = _v.z > 0;
		_v.applyMatrix4( cam.projectionMatrix );
		return { x: ( _v.x * 0.5 + 0.5 ) * this.w, y: ( - _v.y * 0.5 + 0.5 ) * this.h, on: ! behind && Math.abs( _v.x ) < 1.05 && Math.abs( _v.y ) < 1.05, behind };

	}

	// MTS-B symbology after real Reaper sensor screens (the user's references):
	//   top:          heading tape (true bearing of the line of sight) with its readout box, the laser
	//                 status under it (SAFE / ARMED / LASING), radio below
	//   top left:     field of view, polarity, track mode, zoom, air temperature
	//   top right:    UTC, ACFT position, height above target (HAT), heading / ground speed
	//   left:         gimbal elevation scale (+60 .. -120) with its caret
	//   centre:       crosshair with an open centre; the gate: corner brackets around the tracked vehicle (area
	//                 track: a small fixed gate), its range; time to impact under it
	//   bottom right: TGT position (lat / long, MGRS), BRG, RNG (m, NM), THD (ground distance), ELV
	//   bottom left:  weapon and its state, laser code, CDE
	//   bottom:       mission clock, azimuth scale
	// On splash the brackets blink while the crosshair and label stay visible.
	// st: { sensor, mode: 'IR' | 'EO', pol, lasing, armed, weapon: { name, text }, inflight: [ { name, tti } ],
	//       markpoints: [ { id, x, y, z, ff?, approx? } ], cde: n, ff: friendlies inside danger close, confirm, hold (not
//       cleared), armText, active, splash, mission (s), airC }
	draw( st ) {

		const { c, w: Wd, h: Hd } = this;
		const S = st.sensor, AC = S.ac;
		INK = SYMBOLOGY[ this.symbology ] || SYMBOLOGY.white;
		c.setTransform( this.dpr, 0, 0, this.dpr, 0, 0 );
		c.clearRect( 0, 0, Wd, Hd );
		c.globalAlpha = st.active ? 1 : 0.5;
		const narrow = Wd < 700, fs = Wd < 400 ? 10.5 : Wd < 700 ? 11.5 : Wd < 1100 ? 12.5 : 13.5, lh = Math.round( fs * 1.42 );
		const font = `${ fs }px "B612 Mono", ui-monospace, Menlo, Consolas, monospace`;
		const bold = ( k = 0 ) => `700 ${ fs + k }px "B612 Mono", ui-monospace, Menlo, monospace`;
		c.font = font;
		c.lineJoin = 'round';
		c.miterLimit = 2;
		c.textBaseline = 'alphabetic';
		const YEL = '#ffd84a';
		// symbology burned into the video: crisp, one colour, a thin dark edge (not a heavy outline)
		const Tx = ( s, x, y, al, col ) => {

			c.textAlign = al || 'left';
			c.lineWidth = 2.4;
			c.strokeStyle = 'rgba(0,0,0,.62)';
			c.strokeText( s, x, y );
			c.fillStyle = col || INK;
			c.fillText( s, x, y );

		};

		const Ln = ( pts, wd, col ) => {

			c.beginPath();
			for ( let i = 0; i < pts.length; i += 4 ) {

				c.moveTo( pts[ i ], pts[ i + 1 ] );
				c.lineTo( pts[ i + 2 ], pts[ i + 3 ] );

			}

			c.lineCap = 'butt';
			c.lineWidth = ( wd || 1.3 ) + 1.6;
			c.strokeStyle = 'rgba(0,0,0,.5)';
			c.stroke();
			c.lineWidth = wd || 1.3;
			c.strokeStyle = col || INK;
			c.stroke();

		};

		const Box = ( x, y, w, h, col ) => Ln( [ x, y, x + w, y, x + w, y, x + w, y + h, x + w, y + h, x, y + h, x, y + h, x, y ], 1.2, col );
		const Tri = ( x, y, ang, s, col ) => {

			c.save();
			c.translate( x, y );
			c.rotate( ang );
			c.beginPath();
			c.moveTo( 0, 0 );
			c.lineTo( - s * 0.6, - s );
			c.lineTo( s * 0.6, - s );
			c.closePath();
			c.lineWidth = 3;
			c.strokeStyle = 'rgba(0,0,0,.7)';
			c.stroke();
			c.fillStyle = col || INK;
			c.fill();
			c.restore();

		};

		const m = 14, top = m + fs, cx = Wd / 2, cy = Hd / 2;
		const blink = ( S.t * 2.2 ) % 1 < 0.6;
		const splashing = st.splash >= 0 && st.splash < 1.25;
		const gate = trackGate( this, S );

		// ---- geometry of the line of sight
		const dx = S.spi.x - AC.pos.x, dz = S.spi.z - AC.pos.z, hor = Math.hypot( dx, dz ), slr = Math.hypot( hor, AC.alt - S.spiY );
		const brg = ( Math.atan2( dx, - dz ) * R2D + 360 ) % 360, az = ( ( brg - AC.hdg + 540 ) % 360 ) - 180, el = - Math.atan2( AC.alt, hor ) * R2D;
		const fovs = S.fovs;
		const now = new Date();
		const { lat, lon } = latLon( S.spi.x, S.spi.z );
		const ac = latLon( AC.pos.x, AC.pos.z );
		const hat = AC.alt - S.spiY;

		// ---- heading tape
		{

			const tw = Math.min( 420, Wd * 0.36 ), ty = m + 26, span = 60; // degrees across
			const x0 = cx - tw / 2;
			const pts = [];
			for ( let d = Math.ceil( ( brg - span / 2 ) / 5 ) * 5; d <= brg + span / 2; d += 5 ) {

				const x = cx + ( d - brg ) / span * tw;
				const major = ( ( d % 10 ) + 10 ) % 10 === 0;
				pts.push( x, ty, x, ty - ( major ? 9 : 5 ) );
				if ( major && Math.abs( x - cx ) > 42 ) Tx( p3( ( d + 360 ) % 360 ), x, ty - 12, 'center' );

			}

			Ln( [ x0, ty, x0 + tw, ty, ...pts ], 1.1 );
			// readout box and caret
			c.font = bold( 1 );
			const label = p3( brg ) + 'T';
			Box( cx - 26, ty - 31, 52, lh + 2 );
			Tx( label, cx, ty - 31 + lh - 1, 'center' );
			c.font = font;
			Tri( cx, ty + 2, Math.PI, 7 );

		}

		// ---- laser status, north arrow
		{

			const ly = m + 26 + lh + 10;
			const ls = st.lasing ? 'LASER FIRING' : st.armed ? ( st.armText || 'Laser ARMED' ) : 'Laser SAFE';
			Tx( ls, cx, ly, 'center', st.lasing ? AMB : INK );
			const a = this.proj( S.spi.x, 0, S.spi.z ), b = this.proj( S.spi.x, 0, S.spi.z - 200 );
			const ang = Math.atan2( b.x - a.x, - ( b.y - a.y ) );
			const nx = cx + Math.min( 260, Wd * 0.22 ), ny = m + 36, r = 11;
			c.save();
			c.translate( nx, ny );
			c.rotate( ang );
			Ln( [ 0, r, 0, - r, 0, - r, - 4, - r + 6, 0, - r, 4, - r + 6 ], 1.3 );
			c.restore();
			Tx( 'N', nx + Math.sin( ang ) * ( r + 9 ), ny - Math.cos( ang ) * ( r + 9 ) + fs * 0.36, 'center' );

		}

		// ---- top left: sensor mode block
		const L0 = top + 4;
		Tx( S.fovName(), m, L0 );
		Tx( st.mode === 'IR' ? ( st.pol ? 'BLK1' : 'WHT1' ) : 'DTV', m, L0 + lh );
		Tx( S.track ? 'OVEH' : 'OAREA', m, L0 + lh * 2 );
		Tx( `${ S.fov.toFixed( S.fov < 2 ? 2 : 1 ) }°  ${ ( fovs[ 0 ] / S.fov ).toFixed( 1 ) }X`, m, L0 + lh * 3 );
		Tx( `${ Math.round( st.airC ?? 14 ) }C`, m, L0 + lh * 4 );

		// ---- top right: aircraft block
		Tx( `${ p2( now.getUTCHours() ) }:${ p2( now.getUTCMinutes() ) }:${ p2( now.getUTCSeconds() ) }Z`, Wd - m, top, 'right' );
		Tx( 'ACFT ' + dm( ac.lat, 'N', 'S' ), Wd - m, top + lh, 'right' );
		Tx( dm( ac.lon, 'E', 'W' ), Wd - m, top + lh * 2, 'right' );
		Tx( `${ fmt( hat * 3.28084 ) } HAT`, Wd - m, top + lh * 3, 'right' );
		Tx( `HDG ${ p3( AC.hdg ) }  GS ${ Math.round( AC.speed * 1.944 ) }`, Wd - m, top + lh * 4, 'right' );
		const noTrk = S.t - S.noTrackT < 1.6 && ! S.track, lost = S.t - S.lostT < 2.5 && ! S.track;
		const trk = S.track ? ( S.coasting ? 'COAST' : S.track.alive === false ? 'TRK WRECK' : 'TRK VEH' ) : S.cue ? 'SLEW' : lost ? 'TRK LOST' : noTrk ? 'NO TRACK' : 'GEO SPI';
		Tx( trk, Wd - m, top + lh * 5, 'right', noTrk || lost || S.coasting ? AMB : INK );
		const ofs = S.track ? Math.hypot( S.trackOffset.x, S.trackOffset.z ) : 0;
		if ( ofs > 0.5 ) Tx( 'OFST ' + ofs.toFixed( 0 ) + 'M', Wd - m, top + lh * 6, 'right' );

		// The ground station has its own scrollable radio log.
		if ( ! this.station ) {

			const ml = this.msgs.filter( ( x ) => S.t - x.t < 13 ).slice( - 3 );
			let y = m + 26 + lh * 2 + 18;
			const maxc = Math.max( 18, Math.floor( Math.min( Wd - 2 * m - 360, 900 ) / ( fs * 0.62 ) ) );
			for ( const mm of ml ) {

				c.globalAlpha = ( st.active ? 1 : 0.5 ) * clamp( ( 13 - ( S.t - mm.t ) ) / 2, 0, 1 );
				const words = ( mm.who + ': ' + mm.text ).split( ' ' );
				let line = '';
				for ( const wd of words ) {

					if ( ( line + ' ' + wd ).trim().length > maxc ) {

						Tx( line, cx, y, 'center', mm.who === 'HAMMER' ? INK : '#cfd3cc' );
						y += lh;
						line = wd;

					} else line = ( line + ' ' + wd ).trim();

				}

				if ( line ) {

					Tx( line, cx, y, 'center', mm.who === 'HAMMER' ? INK : '#cfd3cc' );
					y += lh;

				}

			}

			c.globalAlpha = st.active ? 1 : 0.5;

		}

		// ---- left: gimbal elevation scale
		if ( Hd > 420 ) {

			const x0 = m + 40, yA = Hd * 0.3, yZ = Math.min( Hd * 0.66, this.fireTop - 6 * lh - 12 ), toY = ( d ) => yA + ( yZ - yA ) * ( 60 - d ) / 180;
			const pts = [ x0, yA, x0, yZ ];
			for ( let d = 60; d >= - 120; d -= 15 ) {

				const y = toY( d ), major = d % 60 === 0;
				pts.push( x0, y, x0 + ( major ? 10 : 5 ), y );
				if ( major ) Tx( String( d ), x0 - 6, y + fs * 0.35, 'right' );

			}

			Ln( pts, 1.1 );
			const ye = toY( clamp( el, - 120, 60 ) );
			Tri( x0 + 13, ye, - Math.PI / 2, 7 );
			Tx( el.toFixed( 0 ), x0 + 24, ye + fs * 0.35 );

		}

		// ---- markpoints (on screen: a diamond; off screen: an arrow at the edge with the distance)
		const pointers = [];
		for ( const mp of st.markpoints || [] ) {

			// friendlies in blue; an approximate position (last known, point of origin) as a dashed ring
			const MC = mp.ff ? '#7fd0ff' : YEL;
			if ( gate && S.track && mp.ref === S.track && ! mp.approx && ! mp.ff ) {

				if ( ! S.coasting ) Tx( mp.id, gate.x - gate.w, gate.y - gate.h - 6, 'left', MC );
				continue;

			}
			const q = this.proj( mp.x, mp.y, mp.z );
			if ( q.on ) {

				const s = 7;
				c.save();
				c.translate( q.x, q.y - 10 );
				Ln( [ 0, - s, s, 0, s, 0, 0, s, 0, s, - s, 0, - s, 0, 0, - s ], 1.4, MC );
				c.restore();
				Tx( mp.id, q.x + s + 5, q.y - 10 + fs * 0.35, 'left', MC );
				if ( mp.approx ) {

					// the uncertainty: ~70 m on the ground
					const cp = this.camera.position, dist = Math.hypot( cp.x - mp.x, cp.y - mp.y, cp.z - mp.z );
					const r = clamp( 70 * Hd / ( 2 * dist * Math.tan( this.camera.fov * D2R / 2 ) ), 14, Math.min( Wd, Hd ) * 0.45 );
					c.save();
					c.setLineDash( [ 6, 6 ] );
					c.beginPath();
					c.arc( q.x, q.y, r, 0, Math.PI * 2 );
					c.lineWidth = 1.2;
					c.strokeStyle = MC;
					c.stroke();
					c.restore();

				}

			} else {

				let vx = q.x - cx, vy = q.y - cy;
				if ( q.behind ) {

					vx = - vx;
					vy = - vy;

				}

				const yT = m + 26 + lh * 6, yB = this.fireTop - 14 - lh * 6;
				const hx = Wd / 2 - 70, hy = Math.max( 30, ( yB - yT ) / 2 - 6 ), ccy = ( yT + yB ) / 2;
				const k = Math.min( hx / Math.abs( vx || 1e-6 ), hy / Math.abs( vy || 1e-6 ) );
				const ex = cx + vx * k, ey = ccy + vy * k, a = Math.atan2( vy, vx );
				if ( pointers.some( p => p.id === mp.id && p.ff === mp.ff && Math.hypot( p.x - ex, p.y - ey ) < 58 ) ) continue;
				pointers.push( { x: ex, y: ey, id: mp.id, ff: mp.ff } );
				Tri( ex, ey, a - Math.PI / 2, 9, MC );
				const d = Math.hypot( mp.x - S.spi.x, mp.z - S.spi.z );
				Tx( `${ mp.id } ${ d >= 1000 ? ( d / 1000 ).toFixed( 1 ) + 'KM' : Math.round( d ) + 'M' }`, ex - Math.cos( a ) * 24, ey - Math.sin( a ) * 24 + fs * 0.35, 'center', MC );

			}

		}

		// Keep the centre clear through the flash. The gate distinguishes coast from lock
		// even in monochrome, and the time readout stays clear of the azimuth scale.
		const u = Math.min( Wd, Hd ), g = Math.max( 5, u * 0.009 ), arm = Math.max( 12, u * 0.024 );
		if ( gate ) {

			c.save();
			if ( S.coasting ) c.setLineDash( [ 5, 3 ] );
			const col = S.coasting ? AMB : INK;
			if ( gateVisible( st.splash ) ) Ln( gate.lines, S.track ? 1.8 : 1.35, col );
			const gm = gate.metres;
			const label = S.coasting ? 'COAST' : gm < 1000 ? `${ Math.max( 1, Math.round( gm ) ) }M` : `${ ( gm / 1000 ).toFixed( 1 ) }KM`;
			c.setLineDash( [] );
			Tx( label, gate.x + gate.w + 7, gate.y + gate.h - 1, 'left', col );
			c.restore();

		}
		Ln( [ cx - g - arm, cy, cx - g, cy, cx + g, cy, cx + g + arm, cy, cx, cy - g - arm, cx, cy - g, cx, cy + g, cx, cy + g + arm ], 1.55 );
		drawSpot( this, st );

		const tx = Math.min( Wd - 108, Math.max( cx + u * 0.15, gate ? gate.x + gate.w + 12 : 0 ) );
		if ( st.inflight && st.inflight.length ) {

			const wp = st.inflight.reduce( ( a, b ) => a.tti < b.tti ? a : b );
			c.font = bold( 3 );
			Tx( `TTI ${ Math.max( 0.1, wp.tti ).toFixed( 1 ).padStart( 4, '0' ) }`, tx, cy - 6 );
			c.font = font;
			Tx( `${ wp.name }${ st.inflight.length > 1 ? '  +' + ( st.inflight.length - 1 ) : '' }`, tx, cy + lh - 6 );

		} else if ( splashing ) {

			c.save();
			c.globalAlpha *= ease( ( st.splash - 0.06 ) / 0.12 ) * ease( ( 1.25 - st.splash ) / 0.35 );
			c.font = bold( 2 );
			Tx( 'SPLASH', tx, cy - 6 );
			c.restore();

		}

		// ---- bottom right: the target block
		const yB = this.fireTop - 12;
		{

			const xr = Wd - m;
			const rows = [
				`TGT ${ mgrs( lat, lon ) }`,
				`${ dm( lat, 'N', 'S' ) }`,
				`${ dm( lon, 'E', 'W' ) }`,
				`BRG ${ p3( brg ) }   RNG ${ fmt( slr ) }M`,
				`RNG ${ ( slr / 1852 ).toFixed( 2 ) }NM  THD ${ fmt( hor ) }M`,
				`ELV ${ fmt( GEO.elevFt ) }F`,
			];
			const n = narrow ? 3 : rows.length;
			rows.slice( 0, n ).forEach( ( r, i ) => Tx( r, xr, yB - ( n - 1 - i ) * lh, 'right' ) );

		}

		// ---- bottom left: weapon, laser code, CDE
		{

			const lines = [
				st.armed ? 'ARM' : 'SAFE',
				st.rescue ? 'CLINIC RELAY' : st.weapon ? st.weapon.text : '',
				'LTM 1688',
			];
			lines.forEach( ( r, i ) => Tx( r, m, yB - ( lines.length - 1 - i ) * lh - lh * 2, 'left' ) );
			const mt = Math.max( 0, st.mission || 0 );
			Tx( `MISSION ${ p2( Math.floor( mt / 3600 ) ) }:${ p2( Math.floor( mt / 60 ) % 60 ) }:${ p2( Math.floor( mt % 60 ) ) }`, m, yB, 'left' );

		}

		if ( st.active ) {

			const yW = yB - lh * 2;
			if ( st.hold ) Tx( 'HOLD FIRE  ·  NOT CLEARED', cx, yW, 'center', AMB );
			else if ( st.confirm ) {

				if ( blink ) Tx( st.ff > 0 && ! st.cde ? 'DANGER CLOSE. PRESS FIRE AGAIN TO RELEASE' : 'CDE HIGH. PRESS FIRE AGAIN TO RELEASE', cx, yW, 'center', AMB );

			} else if ( st.ff > 0 ) Tx( `DANGER CLOSE  FF INSIDE ${ st.weapon ? st.weapon.dc : '' }M`, cx, yW, 'center', AMB );
			else if ( st.cde > 0 ) Tx( `CDE  ${ st.cde } CIV INSIDE ${ st.weapon ? st.weapon.name : '' } RADIUS`, cx, yW, 'center', AMB );

		}

		// ---- bottom centre: azimuth of the line of sight relative to the aircraft
		if ( ! narrow ) {

			const xa = cx - 130, xz = cx + 130, ya = yB - lh * 0.85;
			const pts = [ xa, ya, xz, ya ];
			for ( let d = - 180; d <= 180; d += 30 ) {

				const x = xa + ( xz - xa ) * ( d + 180 ) / 360;
				pts.push( x, ya, x, ya - ( d % 90 ? 4 : 8 ) );

			}

			Ln( pts, 1 );
			Tri( xa + ( xz - xa ) * ( az + 180 ) / 360, ya + 2, Math.PI, 6 );
			Tx( `AZ ${ az >= 0 ? '+' : '' }${ az.toFixed( 0 ) }`, cx, ya + lh + 2, 'center' );

		}

		c.globalAlpha = 1;

	}

}
