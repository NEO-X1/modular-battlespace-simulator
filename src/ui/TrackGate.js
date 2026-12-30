// Both displays use the same video coordinates. Size the corners to the vehicle's
// silhouette, easing out to an open, dashed square when the picture is obscured.
export function trackGate( hud, S ) {

	const v = S.track, u = Math.min( hud.w, hud.h ), cam = hud.camera;
	const p = v ? v.position : S.spi;
	const x = S.coasting ? S.spiCmd.x - S.trackOffset.x : p.x;
	const z = S.coasting ? S.spiCmd.z - S.trackOffset.z : p.z;
	const y = S.coasting ? 0.9 : v ? p.y + 0.9 : S.spiY;
	const q = v ? hud.proj( x, y, z ) : { x: hud.w / 2, y: hud.h / 2, on: true };
	if ( ! v || ! q.on ) hud.gateSize = null;
	if ( ! q.on ) return null;
	const c = cam.position;
	const pxm = hud.h * cam.projectionMatrix.elements[ 5 ] / ( 2 * Math.max( 1, Math.hypot( c.x - x, c.y - y, c.z - z ) ) );
	let w = u * 0.11, h = w;
	if ( v ) {

		const len = v.len || 5, yaw = v.yaw || 0;
		const a = Math.cos( yaw ), b = Math.sin( yaw ), e = cam.matrixWorldInverse.elements;
		const acquire = Math.exp( - Math.max( 0, S.t - S.lockT ) * 11 );
		const coast = 1 - Math.exp( - S.coastT * 6 );
		// Smooth the projected silhouette in metres so the centre and zoom stay
		// in sync with the image. Start fresh on a new lock or a time reset.
		const prev = hud.gateSize;
		const sameLock = prev && prev.track === v && prev.lockT === S.lockT && S.t >= prev.t;
		const blend = sameLock ? 1 - Math.exp( - ( S.t - prev.t ) / 0.09 ) : 1;
		const extent = ( i, previous ) => {

			// Project the long axis, width and height of a coarse box onto this screen axis.
			const size = len * Math.abs( a * e[ i ] - b * e[ i + 8 ] )
				+ Math.min( 2.6, len * 0.4 ) * Math.abs( b * e[ i ] + a * e[ i + 8 ] )
				+ len * 0.4 * Math.abs( e[ i + 4 ] );
			return sameLock ? previous + ( size - previous ) * blend : size;

		};
		const width = extent( 0, prev?.width ), height = extent( 1, prev?.height );
		hud.gateSize = { track: v, lockT: S.lockT, t: S.t, width, height };
		const radiusFor = ( size ) => {

			const radius = Math.max( 16, size * pxm * 0.53 + 5 );
			const open = Math.max( 23, len * pxm * 0.72 );
			return Math.min( u * 0.32, radius + coast * ( open - radius ) + acquire * u * 0.064 );

		};
		w = radiusFor( width );
		h = radiusFor( height );

	}
	const arm = Math.min( 26, Math.max( 7, Math.min( w, h ) * 0.32 ) ), lines = [];
	for ( const i of [ - 1, 1 ] ) for ( const j of [ - 1, 1 ] ) {

		const gx = q.x + w * i, gy = q.y + h * j;
		lines.push( gx, gy, gx - i * arm, gy, gx, gy, gx, gy - j * arm );

	}
	return { x: q.x, y: q.y, w, h, metres: 2 * w / pxm, lines };

}

// Blink only the brackets for three seconds, starting dark at impact.
export function gateVisible( splash ) {

	return ! ( splash >= 0 && splash < 3 ) || ( splash * 6 ) % 1 >= 0.5;

}

// A small detector response inside the open centre. Respect IR polarity.
export function drawSpot( hud, st ) {

	if ( ! st.lasing || st.mode !== 'IR' ) return;
	const S = st.sensor, c = hud.c;
	if ( ( S.t * 12 ) % 1 >= 0.5 ) return;
	const q = hud.proj( S.spi.x, S.spiY, S.spi.z );
	if ( ! q.on ) return;
	const r = 9, ink = st.pol ? '0,0,0' : '255,255,255';
	const gr = c.createRadialGradient( q.x, q.y, 0, q.x, q.y, r );
	gr.addColorStop( 0, `rgba(${ ink },1)` );
	gr.addColorStop( 0.32, `rgba(${ ink },0.38)` );
	gr.addColorStop( 1, `rgba(${ ink },0)` );
	c.fillStyle = gr;
	c.fillRect( q.x - r, q.y - r, r * 2, r * 2 );

}
