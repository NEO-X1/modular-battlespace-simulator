// Small line drawings used only in the mission planner.
const symbols = {
	convoy: 'M2 17V6h13v11H8m7-8h4l3 4v4h-2m-5 0h1M4 17H2m6 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
	tic: 'M3 13 12 6l9 7M3 19l9-7 9 7',
	scoot: 'M6 20 19 7m-7 0h7v7M3 15l5-5m3 12 4-4M2 9l3-3',
	missile: 'M8 14 15 4l6-2-1 6-9 9zM9 12l-5 1-2 3 6-1m5 1-1 5-3 1 1-5M6 18l-3 3M14 7l3 3',
	vbied: 'M12 3 1.8 20h20.4L12 3zm0 6v5m0 2.8v.4',
	overwatch: 'M1 12q11-16 22 0-11 16-22 0zm15 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
	night: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11z',
	day: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
	dawn: 'M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 8V2m-3 3 3-3 3 3M2 10l2 2m16 0 2-2',
	dusk: 'M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 2v6m-3-3 3 3 3-3M2 10l2 2m16 0 2-2',
};

function icon( id ) {

	return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${ symbols[ id ] }"/></svg>`;

}

export function decorateChoices( root, platforms ) {

	const rows = root.querySelectorAll( '#selScenario button' );
	root.querySelector( '#scenarioCount' ).textContent = String( rows.length ).padStart( 2, '0' );
	rows.forEach( ( b, i ) => {

		b.insertAdjacentHTML( 'afterbegin', icon( b.dataset.id ) );
		b.insertAdjacentHTML( 'beforeend', `<span aria-hidden="true">0${ i + 1 }</span>` );

	} );
	for ( const b of root.querySelectorAll( '#selAircraft button' ) ) {

		const p = platforms[ b.dataset.id ];
		b.innerHTML = `<img alt="" src="${ import.meta.env.BASE_URL }menu/${ p.id }.svg">
			<strong>${ p.name }</strong><span>${ p.callsign } · ${ p.pod }</span>`;

	}
	for ( const b of root.querySelectorAll( '#times button' ) ) b.insertAdjacentHTML( 'afterbegin', icon( b.dataset.time ) );
	const clock = root.querySelector( 'time' );
	const tick = () => {

		if ( ! root.hidden ) clock.textContent = new Date().toISOString().slice( 11, 19 ) + ' UTC';

	};
	tick();
	setInterval( tick, 1000 );

}

// One square street plan per city. The canvas is cropped by CSS, so the
// street proportions and map centre stay fixed on a window resize.
function drawCity( ctx, { half, roads, buildings } ) {

	const scale = ctx.canvas.width / ( half * 2 );
	ctx.setTransform( scale, 0, 0, scale, half * scale, half * scale );
	ctx.fillStyle = '#142329';
	ctx.fillRect( -half, -half, 2 * half, 2 * half );
	ctx.fillStyle = '#30454b';
	for ( const { pts } of buildings ) {

		ctx.beginPath();
		for ( const [ x, y ] of pts ) ctx.lineTo( x, y );
		ctx.fill();

	}
	ctx.lineJoin = ctx.lineCap = 'round';
	const minor = new Path2D(), main = new Path2D(), major = new Path2D();
	for ( const { pts, cls } of roads ) {

		const path = /^(trunk|primary|secondary)/.test( cls ) ? major : cls.startsWith( 'tertiary' ) ? main : minor;
		pts.forEach( ( [ x, y ], i ) => i ? path.lineTo( x, y ) : path.moveTo( x, y ) );

	}
	for ( const [ path, width, color ] of [
		[ minor, 7, '#49636a' ], [ main, 12, '#688489' ], [ major, 26, '#17282c' ], [ major, 14, '#91aaa9' ],
	] ) {

		ctx.strokeStyle = color;
		ctx.lineWidth = width;
		ctx.stroke( path );

	}

}

export async function previewCity( canvas, city ) {

	if ( canvas.dataset.map === city.map ) return;
	canvas.dataset.map = city.map;
	canvas.hidden = true;
	try {

		const response = await fetch( `${ import.meta.env.BASE_URL }maps/${ city.map }.json` );
		if ( ! response.ok ) return;
		const data = await response.json();
		if ( canvas.dataset.map !== city.map ) return;
		canvas.width = canvas.height = 1280;
		drawCity( canvas.getContext( '2d' ), data );
		canvas.hidden = false;

	} catch ( e ) {

		console.warn( 'City preview unavailable', e );

	}

}
