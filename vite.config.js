import { defineConfig } from 'vite';

export default defineConfig( {
	// relative asset paths: the build runs from the desktop shell's app:// origin
	base: './',
	build: { target: 'esnext', chunkSizeWarningLimit: 4000 },
	server: { port: 5191, strictPort: true, host: '127.0.0.1' },
} );
