// Desktop shell: runs the built game (dist/) in its own window on the dedicated GPU.
//
// The game is plain WebGPU, so this is Chromium's WebGPU (Dawn on D3D12) like in the browser, with
// the defaults changed for a game: the high-performance GPU on laptops that also have integrated
// graphics, no GPU watchdog during the first-launch shader compile, no background throttling, and a
// dialog instead of a frozen frame when the GPU device is lost.
//
//   npm run app            build and run
//   npm run app:dev        run against the Vite dev server (MQ9_DEV_URL): edits reload the game
//   npm run package        build release/MBS-win32-x64/MBS.exe
//
// Keys: F11 fullscreen, F12 developer tools, Ctrl+R reload. Log: %APPDATA%/MQ9/mq9.log

const { app, BrowserWindow, Menu, dialog, net, protocol, shell } = require( 'electron' );
const fs = require( 'node:fs' );
const path = require( 'node:path' );
const { pathToFileURL } = require( 'node:url' );

const ROOT = path.join( __dirname, '..', 'dist' );
const ORIGIN = 'app://mq9';
// live development: load the Vite dev server instead of the built game
const DEV_URL = process.env.MQ9_DEV_URL || null;

// Dual-GPU laptops (Intel + NVIDIA/AMD): Chromium otherwise runs WebGPU on the integrated GPU and
// ignores the game's powerPreference: 'high-performance'.
app.commandLine.appendSwitch( 'force_high_performance_gpu' );
app.commandLine.appendSwitch( 'use-webgpu-power-preference', 'force-high-performance' );
// the first launch compiles several hundred pipelines; the watchdog can kill the GPU process meanwhile
app.commandLine.appendSwitch( 'disable-gpu-watchdog' );
app.commandLine.appendSwitch( 'ignore-gpu-blocklist' );
app.commandLine.appendSwitch( 'disable-renderer-backgrounding' );
app.commandLine.appendSwitch( 'disable-background-timer-throttling' );

// a secure, standard origin: WebGPU needs a secure context, and fetch() / ES modules need a real origin
protocol.registerSchemesAsPrivileged( [
	{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
] );

const title = require( '../package.json' ).productName;
app.setName( title );
// Keep the original browser profile and app://mq9 origin for saved player preferences.
const profile = path.join( app.getPath( 'appData' ), 'MQ9' );
fs.mkdirSync( profile, { recursive: true } );
app.setPath( 'userData', profile );
app.setPath( 'sessionData', profile );
if ( ! app.requestSingleInstanceLock() ) app.quit();

// ---- log

// a closed stdout (a parent that stopped reading) must not crash the game
process.stdout.on( 'error', () => {} );

const logFile = path.join( app.getPath( 'userData' ), 'mq9.log' );
try {

	fs.mkdirSync( path.dirname( logFile ), { recursive: true } );
	fs.writeFileSync( logFile, '' );

} catch {}

function log( ...parts ) {

	const line = `[${ new Date().toISOString() }] ${ parts.join( ' ' ) }\n`;
	try {

		process.stdout.write( line );

	} catch {}
	try {

		fs.appendFileSync( logFile, line );

	} catch {}

}

// ---- window

let win = null;
let crashDialogOpen = false;

async function crashed( message ) {

	log( 'CRASH', message );
	if ( crashDialogOpen || ! win || win.isDestroyed() ) return;
	crashDialogOpen = true;
	const { response } = await dialog.showMessageBox( win, {
		type: 'error',
		title,
		message: 'The graphics device stopped responding.',
		detail: `${ message }\n\nReloading usually fixes it. If it keeps happening, lower the render resolution in Settings (Esc) or update the graphics driver.\n\nLog: ${ logFile }`,
		buttons: [ 'Reload', 'Quit' ],
		defaultId: 0,
		cancelId: 1,
	} );
	crashDialogOpen = false;
	if ( response === 0 ) win.webContents.reload();
	else app.quit();

}

function createWindow() {

	win = new BrowserWindow( {
		width: 1600,
		height: 900,
		fullscreen: true,
		show: false,
		title,
		backgroundColor: '#000000',
		autoHideMenuBar: true,
		webPreferences: {
			preload: path.join( __dirname, 'preload.cjs' ),
			backgroundThrottling: false,
			autoplayPolicy: 'no-user-gesture-required',
			contextIsolation: true,
			sandbox: true,
		},
	} );
	Menu.setApplicationMenu( null );
	require( './fullscreen.cjs' )( win );

	win.once( 'ready-to-show', () => win.show() );

	win.webContents.on( 'before-input-event', ( event, input ) => {

		if ( input.type !== 'keyDown' ) return;
		if ( input.key === 'F11' ) {

			win.setFullScreen( ! win.isFullScreen() );
			event.preventDefault();

		} else if ( input.key === 'F12' ) {

			win.webContents.toggleDevTools();
			event.preventDefault();

		} else if ( input.control && input.key.toLowerCase() === 'r' ) {

			win.webContents.reload();
			event.preventDefault();

		}

	} );

	// links (credits, …) open in the default browser, never inside the game window
	win.webContents.setWindowOpenHandler( ( { url } ) => {

		if ( /^https?:/.test( url ) ) shell.openExternal( url );
		return { action: 'deny' };

	} );
	win.webContents.on( 'will-navigate', ( event, url ) => {

		if ( url.startsWith( ORIGIN ) || ( DEV_URL && url.startsWith( DEV_URL ) ) ) return;
		event.preventDefault();
		if ( /^https?:/.test( url ) ) shell.openExternal( url );

	} );

	win.webContents.on( 'console-message', ( { level, message } ) => {

		if ( level === 'error' || level === 'warning' ) log( level.toUpperCase(), message );
		if ( message.startsWith( 'WebGPU device lost' ) ) crashed( message );

	} );
	win.webContents.on( 'render-process-gone', ( event, details ) => crashed( `The game process ended (${ details.reason }).` ) );
	win.webContents.on( 'did-finish-load', logAdapter );

	win.loadURL( DEV_URL || ORIGIN + '/index.html' );

}

// which GPU the game actually got, for the log
async function logAdapter() {

	try {

		const info = await win.webContents.executeJavaScript( `navigator.gpu && navigator.gpu.requestAdapter( { powerPreference: 'high-performance' } )
			.then( ( a ) => a ? [ a.info.vendor, a.info.architecture, a.info.description ].filter( Boolean ).join( ' / ' ) : 'none' )` );
		log( 'WebGPU adapter:', info || 'WebGPU not available' );

	} catch ( e ) {

		log( 'WebGPU adapter: query failed', e.message );

	}

}

app.on( 'child-process-gone', ( event, details ) => {

	if ( details.type === 'GPU' ) crashed( `The GPU process ended (${ details.reason }, exit code ${ details.exitCode }).` );

} );

app.on( 'second-instance', () => {

	if ( ! win ) return;
	if ( win.isMinimized() ) win.restore();
	win.focus();

} );

app.whenReady().then( async () => {

	protocol.handle( 'app', ( request ) => {

		const file = path.join( ROOT, decodeURIComponent( new URL( request.url ).pathname ) );
		if ( path.relative( ROOT, file ).startsWith( '..' ) ) return new Response( 'Not found', { status: 404 } );
		// a missing file: a plain 404 (fetching it from disk would fail the request as a network error)
		if ( ! fs.existsSync( file ) ) {

			log( 'not found:', path.relative( ROOT, file ) );
			return new Response( 'Not found', { status: 404 } );

		}

		// HEAD (the brief checks which city maps are there): answered here, a file fetch can't do it
		if ( request.method === 'HEAD' ) return new Response( null, { status: 200, headers: { 'content-type': file.endsWith( '.json' ) ? 'application/json' : 'application/octet-stream' } } );
		return net.fetch( pathToFileURL( file ).toString() );

	} );

	log( `${ title } ${ app.getVersion() }, Electron ${ process.versions.electron }, Chromium ${ process.versions.chrome }` );
	try {

		const gpu = await app.getGPUInfo( 'basic' );
		for ( const d of gpu.gpuDevice || [] ) log( `GPU ${ d.active ? '(active)' : '        ' } vendor 0x${ d.vendorId.toString( 16 ) } device 0x${ d.deviceId.toString( 16 ) }` );

	} catch {}

	createWindow();

} );

app.on( 'window-all-closed', () => app.quit() );
