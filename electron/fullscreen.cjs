// Keep the pause menu in sync with F11 and native window changes.
module.exports = function bindFullscreen( win ) {

	const contents = win.webContents;
	const sync = () => contents.send( 'window-mode', win.isFullScreen() );
	contents.on( 'did-finish-load', sync );
	win.on( 'enter-full-screen', sync );
	win.on( 'leave-full-screen', sync );
	contents.ipc.on( 'toggle-window-mode', event => {

		if ( event.senderFrame === contents.mainFrame ) win.setFullScreen( ! win.isFullScreen() );

	} );

};
