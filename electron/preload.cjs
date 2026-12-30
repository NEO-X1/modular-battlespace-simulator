const { ipcRenderer } = require( 'electron' );

// The desktop window and the enlarged sensor view have independent controls.
ipcRenderer.on( 'window-mode', ( event, fullscreen ) => {

	const button = document.getElementById( 'windowMode' );
	if ( ! button ) return;
	button.hidden = false;
	button.textContent = fullscreen ? 'Exit full screen · F11' : 'Enter full screen · F11';
	button.onclick = () => ipcRenderer.send( 'toggle-window-mode' );

} );
