// Live development: starts the Vite dev server and opens the desktop shell on it (same GPU switches as
// the packaged game). Saving a source file reloads the game window.
//   npm run app:dev
import { spawn } from 'node:child_process';
import { createServer } from 'vite';

const server = await createServer( { configFile: new URL( '../vite.config.js', import.meta.url ).pathname.replace( /^\/(\w:)/, '$1' ) } );
await server.listen();
const url = server.resolvedUrls.local[ 0 ];
console.log( `dev server: ${ url }` );

const env = { ...process.env, MQ9_DEV_URL: url };
delete env.ELECTRON_RUN_AS_NODE; // set inside VS Code's terminal: electron would start as plain node
const electron = ( await import( 'electron' ) ).default;
const child = spawn( electron, [ '.' ], { stdio: 'inherit', env, cwd: new URL( '..', import.meta.url ).pathname.replace( /^\/(\w:)/, '$1' ) } );
child.on( 'exit', async ( code ) => {

	await server.close();
	process.exit( code ?? 0 );

} );
