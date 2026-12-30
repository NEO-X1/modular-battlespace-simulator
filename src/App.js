import { Vector3, Color, MathUtils } from './engine/index.js';
import { Group } from './engine/scene/Group.js';
import { Mesh } from './engine/scene/Mesh.js';
import { Builder } from './city/GeoBuilder.js';
import { HeightField } from './city/HeightField.js';
import { GPU } from './engine/gpu/GPU.js';
import { SunShadows } from './engine/render/Shadows.js';
import { FrameUniforms } from './engine/render/Frame.js';
import { FullscreenPass } from './engine/render/FullscreenPass.js';
import { SCENE_FORMATS, DEPTH_FORMAT } from './engine/render/SceneRenderer.js';

import { Engine } from './core/Engine.js';
import { G } from './core/Globals.js';
import { SceneRenderer, LAYERS } from './core/SceneRenderer.js';

import { Atmosphere, SUN_ILLUMINANCE } from './sky/Atmosphere.js';
import { Sky, sunDirectionFromTime } from './sky/Sky.js';
import { SkyProClouds } from './sky/SkyProClouds.js';
import { Environment } from './sky/Environment.js';

import { LocalLights } from './materials/LocalLights.js';
import { installCityBounce } from './materials/CityBounce.js';
import { FireSmoke } from './fx/FireSmoke.js';
import { DryLens } from './post/DryLens.js';
import { PostFX } from './post/PostFX.js';
import { AirHaze } from './post/AirHaze.js';
import { updateCameraVelocity } from './post/CameraVelocity.js';

import { loadCityTextures } from './city/CityTextures.js';
import { createCityMaterial, createWindowMaterial } from './city/CityMaterial.js';
import { Colliders } from './city/Colliders.js';
import { OsmCity } from './city/OsmCity.js';
import { Thermal, thermalModule } from './thermal/Thermal.js';
import { SensorPost } from './sensor/SensorPost.js';
import { Sensor } from './sim/Sensor.js';
import { Hud, GEO } from './ui/Hud.js';
import { ApacheHud } from './ui/ApacheHud.js';
import { Windshield } from './ui/Windshield.js';
import { Traffic } from './sim/Traffic.js';
import { Strike } from './sim/Strike.js';
import { Blast } from './fx/Blast.js';
import { People } from './sim/People.js';
import { mulberry32 } from './util/Noise.js';
import { loadScans, ScanSet } from './world/Scans.js';
import { loadCars } from './world/CarModels.js';
import { setScannedCars } from './world/VehicleModels.js';
import { dressCity } from './world/Dressing.js';
import { PLATFORMS } from './data/Platforms.js';
import { THEATRES } from './data/Theatres.js';
import { readMission } from './data/Scenarios.js';
import { Weather } from './sim/Weather.js';

const _up = new Vector3( 0, 1, 0 );

export const TIMES = { night: 22.5, dawn: 6.3, day: 11.0, dusk: 17.6 };

// MQ-9 sensor operator: the Tidewater / Mosul WebGPU renderer seen through the MTS-B ball from the
// Reaper's orbit. The same scene renders as daylight TV (EO: the full lighting, sky, haze) or as long-
// wave infrared (IR: thermal radiance from Thermal.js, an IR sky, no visible haze), then goes through
// the sensor processing (SensorPost: AGC, polarity, noise, persistence) to the screen; the HUD draws the
// symbology over it.
export class App {

	constructor() {

		this.settings = { timeOfDay: TIMES.night, sunAzimuth: 0, exposure: 0.6 };
		this.mode = 'IR';
		this.pol = 0;
		this.active = false;
		this.jolt = 0;
		this.glitch = 0;
		this.nextGlitch = 25;
		this.keys = new Set();
		this.qs = new URLSearchParams( location.search );
		this.weather = new Weather( this.qs.get( 'weather' ) );
		this.rand = mulberry32( ( Math.random() * 1e9 ) >>> 0 );
		this.onSortieEnd = null;
		// the mission: where (Theatres.js), in what (Platforms.js), what kind of sortie (Scenarios.js)
		this.mission = readMission( this.qs );
		this.useTheatre( this.mission.theatre );
		this.platform = PLATFORMS[ this.mission.aircraft ];
		this.scenarioId = this.mission.scenario;

	}

	useTheatre( id ) {

		this.mission.theatre = id;
		this.theatre = THEATRES[ id ];
		Object.assign( GEO, { lat0: this.theatre.lat, lon0: this.theatre.lon, elevFt: this.theatre.elevFt } );
		Thermal.climate = this.theatre.climate;

	}

	// simulation time (the frame uniforms' time: craters are stamped with it)
	get time() {

		return G.time.value;

	}

	async init( onProgress = () => {} ) {

		// each stage's time, logged when the game is ready (`load: ...`)
		const times = this.loadTimes = [];
		let stage = null, stageT = performance.now();
		const mark = ( text ) => {

			const now = performance.now();
			if ( stage ) times.push( [ stage, ( now - stageT ) / 1000 ] );
			stage = text;
			stageT = now;

		};

		const progress = async ( p, text ) => {

			if ( text !== stage ) mark( text );
			onProgress( p, text );
			await new Promise( ( r ) => requestAnimationFrame( () => setTimeout( r, 0 ) ) );

		};

		await progress( 0.02, 'Starting the renderer' );
		// the view: the whole window (the Reaper's ground station) or the TEDAC's screen in the Apache's cockpit
		const engine = this.engine = new Engine( document.getElementById( 'view' ) );
		await engine.init();
		const { scene, camera } = engine;
		camera.near = 2;
		camera.far = 60000;
		camera.updateProjectionMatrix();
		this.scene = scene;
		this.camera = camera;

		await progress( 0.05, 'Atmosphere and clouds' );
		this.atmosphere = new Atmosphere( engine );
		this.sky = new Sky( this.atmosphere );
		if ( ! this.qs.has( 'noClouds' ) ) {

			this.clouds = new SkyProClouds( engine, this.atmosphere );
			if ( this.clouds.ready ) await this.clouds.ready;
			this.sky.clouds = this.clouds;
			if ( this.clouds.coverage ) this.clouds.coverage.value = 0.35;

		}

		// cascades around the sensor point, kilometres from the camera (fitted every frame to the slant)
		this.shadows = new SunShadows( { size: 2048, splits: [ 6400, 7600, 13000 ], lightMargin: 600, normalBias: [ 0.35, 1.2, 4 ], bias: 0.00002 } );
		this.shadows.layerMask = ( 1 << LAYERS.OPAQUE ) | ( 1 << LAYERS.TRANSPARENT );
		this.environment = new Environment( engine, scene, this.sky );
		installCityBounce();

		await progress( 0.1, 'Loading textures' );
		const textures = await loadCityTextures( ( f ) => onProgress( 0.1 + f * 0.15, 'Loading textures' ) );
		const vehicleState = Traffic.createState();
		// the real vehicle models (assets/cars) where there are some
		await progress( 0.25, 'Vehicle models' );
		this.cars = await loadCars();
		setScannedCars( this.cars );
		this.materials = {
			city: createCityMaterial( textures ), window: createWindowMaterial(), wire: createCityMaterial( textures, { wire: true } ),
			vehicle: createCityMaterial( textures, { vehicle: vehicleState } ),
		};
		this.materials.vehicle.vehicleState = vehicleState;
		// wreck panels lie on the ground either way up
		this.materials.vehicle.side = 'double';
		// the city's pipelines (the largest shaders) and the explosions', fires' and smoke's compile in the GPU
		// process while the city is built
		this.sceneRenderer = new SceneRenderer( engine.meshRenderer, scene, camera );
		this.localLights = new LocalLights();
		this.blast = new Blast( { depthTexture: this.sceneRenderer.opaqueCopy.depthTexture } );
		scene.add( this.blast.mesh );
		this.fx = new FireSmoke( { depthTexture: this.sceneRenderer.opaqueCopy.depthTexture, lights: this.localLights, clouds: this.clouds } );
		this.fx.addTo( scene );
		this.warmPipelines();
		await progress( 0.27, `Building ${ this.theatre.name.toLowerCase().replace( /\b\w/g, ( c ) => c.toUpperCase() ) }` );
		this.colliders = new Colliders();
		// Try the selected city first, then the remaining installed maps in menu order.
		const base = ( import.meta.env && import.meta.env.BASE_URL ) || '/';
		let map;
		for ( const id of new Set( [ this.mission.theatre, ...Object.keys( THEATRES ) ] ) ) {

			try {

				map = await OsmCity.load( base + 'maps/' + THEATRES[ id ].map + '.json' );

			} catch ( e ) {

				console.warn( `map ${ id } unavailable`, e );
				continue;

			}

			if ( id !== this.mission.theatre ) {

				this.useTheatre( id );
				this.mapFallback = true;

			}
			break;

		}
		if ( ! map ) throw new Error( 'No city maps could be loaded.' );

		this.city = new OsmCity( { scene, materials: this.materials, map, rand: this.rand, look: this.theatre.look } );
		console.log( `city: ${ this.city.stats.buildings } buildings, ${ this.city.stats.meshes } meshes, ${ ( this.city.stats.triangles / 1e6 ).toFixed( 2 ) } M triangles` );

		await progress( 0.33, 'Fires' );
		this.skyBackground = this.sky.background;
		this.irSkyBackground = this.makeIrSky();
		this.buildFires();

		await progress( 0.35, 'Sensor' );
		G.seaLevel.value = 0;
		G.cameraWaterHeight.value = - 1000;
		G.cameraUnderwater.value = 0;
		this.lens = new DryLens();
		this.haze = new AirHaze( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, underwater: this.lens, atmosphere: this.atmosphere,
			sky: this.sky, clouds: this.clouds, terrain: null, csm: this.shadows,
		} );
		this.haze.density.value = 2.2;
		this.post = new PostFX( engine, { sceneRenderer: this.sceneRenderer, camera, underwater: this.lens, clouds: this.clouds, sunDir: this.atmosphere.sunDir, haze: this.haze } );
		this.post.outputFormat = 'rgba16float';
		this.post.aaMode = 'taa';
		this.post.params.vignette.value = 0;
		this.post.params.grain.value = 0;
		// a stabilised sensor ball: no camera motion blur (its tiles also showed as blotches from afar)
		this.post.motionBlur.shutter.value = 0;
		this.sensorPost = new SensorPost();
		this.sensor = new Sensor( { platform: this.platform } );
		this.sensor.spi.set( 30, 0, - 20 );
		this.sensor.spiCmd.copy( this.sensor.spi );
		// the aircraft's own sensor display
		this.hud = this.platform.hud === 'tads' ? new ApacheHud( document.getElementById( 'hud' ), document.getElementById( 'radio' ) ) : new Hud( document.getElementById( 'hud' ) );
		this.hud.camera = camera;

		await progress( 0.355, 'Traffic and targets' );
		this.traffic = new Traffic( { scene, material: this.materials.vehicle, rand: this.rand, graph: this.city.graph } );
		this.strike = new Strike( this );
		// the buildings for the effects: smoke and fragments stop at walls, debris lands on roofs, columns ride over
		this.heights = HeightField.fromCity( this.city, this.strike.bldgs );
		if ( this.deck ) this.windshield = new Windshield( document.getElementById( 'windshield' ), this.city, this.heights );
		this.blast.heights = this.heights;
		this.fx.setHeights( this.heights );

		await progress( 0.357, 'Scanned props' );
		this.scans = await loadScans();
		const set = new ScanSet( this.scans );
		dressCity( { set, city: this.city, traffic: this.traffic, strike: this.strike, rand: this.rand } );
		console.log( `scans: ${ set.count } props, ${ ( set.triangles / 1e6 ).toFixed( 2 ) } M triangles` );
		set.build( scene );
		this.sensor.visible = this.lineOfSight();

		await progress( 0.358, 'People' );
		this.people = await People.load( { scene, cityMaterial: this.materials.city, graph: this.city.graph, rand: this.rand } );
		if ( this.people ) await this.strike.spawnPeople( this.people );
		this.setMode( this.mode );
		this.setTime( this.settings.timeOfDay );
		window.__app = this;
		this.thermal = Thermal; // console / test access

		await progress( 0.36, 'Compiling shaders' );
		await this.precompile();
		await progress( 0.97, 'Warming up' );
		for ( let i = 0; i < 2; i ++ ) {

			this.frame( 1 / 60 );
			await GPU.queue.onSubmittedWorkDone();

		}

		mark( null );
		console.log( 'load: ' + times.map( ( [ s, t ] ) => `${ s } ${ t.toFixed( 2 ) } s` ).join( ', ' ) );

	}

	// the sky in the LWIR: cold toward the zenith, near the air temperature at the horizon
	makeIrSky() {

		const pass = new FullscreenPass( {
			label: 'IR sky', modules: [ thermalModule ], colorFormats: SCENE_FORMATS, depthFormat: DEPTH_FORMAT,
			depthCompare: 'equal', depthWrite: false, depth: 0,
			code: /* wgsl */`
struct SkyOut { @location( 0 ) color: vec4f, @location( 1 ) velocity: vec4f, @location( 2 ) mask: vec4f };
@fragment fn fs( in: FSIn ) -> SkyOut {
	let dir = normalize( viewRay( in.pos.xy * frame.invResolution ) );
	var o: SkyOut;
	o.color = vec4f( vec3f( thSky( dir ) ), 1.0 );
	o.velocity = vec4f( 0.0, 0.0, 0.0, 1.0 );
	o.mask = vec4f( 0.0 );
	return o;
}
`,
		} );
		return { pass, draw: ( rp ) => pass.draw( rp ) };

	}

	buildFires() {

		const fx = this.fx;
		// smoke columns over the city
		for ( const [ x, z, radius, height ] of [ [ 420, - 300, 12, 240 ], [ - 520, 380, 14, 260 ], [ 760, 520, 10, 200 ], [ - 200, - 640, 9, 180 ] ] ) {

			fx.addSmoke( new Vector3( x, 0, z ), { radius, height, darkness: 0.92, density: 1 } );
			fx.addFire( new Vector3( x, 0.5, z ), { size: 2.2, smoke: false } );

		}

		for ( const f of this.city.fires.slice( 0, 10 ) ) {

			if ( f.kind === 'car' ) fx.addFire( f.position, { size: 1.1, smokeHeight: 38 } );
			else if ( f.kind === 'window' ) fx.addFire( f.position.clone().addScaledVector( f.normal, 0.75 ), { size: 0.85, smokeHeight: 26 } );
			else fx.addFire( f.position, { size: 0.45, intensity: 0.7, smokeHeight: 14 } );

		}

		// Only the city's pre-existing fires should start with a full plume.
		for ( const source of [ ...fx.fires, ...fx.smokes ] ) source.age = 90;

	}

	setMode( mode ) {

		this.mode = mode;
		const ir = mode === 'IR';
		Thermal.fields.mode.value = ir ? 1 : 0;
		this.post.params.raw.value = ir ? 1 : 0;
		// no screen-space AO from 6 km: its normals come from a depth too coarse at that range (NaNs)
		this.post.params.aoStrength.value = 0;
		this.post.params.bloom.value = ir ? 0.03 : 0.05;
		this.post.autoExposure.enabled.value = ir ? 0 : 1;
		this.haze.enabled.value = ir ? 0 : 1;
		this.sceneRenderer.background = ir ? this.irSkyBackground : this.skyBackground;
		this.sensorPost.params.mode.value = ir ? 1 : 0;
		// the Apache's day TV is monochrome; each sensor has its own fields of view
		this.sensorPost.params.mono.value = ! ir && this.platform.monoTV ? 1 : 0;
		this.sensor.useFovs( mode );

	}

	setTime( hours ) {

		this.settings.timeOfDay = hours;
		this.lastChannel = undefined;
		this.updateSun();
		this.environment.update( 0, true );

	}

	sunDirAt( hours ) {

		return sunDirectionFromTime( hours, this.theatre.lat ).applyAxisAngle( _up, MathUtils.degToRad( this.settings.sunAzimuth ) );

	}

	updateSun() {

		const dir = this.sunDirAt( this.settings.timeOfDay );
		this.atmosphere.sunDir.value.copy( dir );
		const night = MathUtils.smoothstep( - dir.y, 0.02, 0.18 );
		G.night.value = night;
		this.sky.starIntensity.value = night;
		const moon = new Vector3( - dir.x, Math.abs( dir.y ) * 0.8 + 0.25, - dir.z ).normalize();
		this.sky.moonDir.value.copy( moon );
		G.sunDir.value.copy( dir.y > - 0.07 ? dir : moon );

	}

	applyAtmosphereReadback() {

		const a = this.atmosphere;
		if ( ! a.sunTransmittance ) return;
		const sunTrue = a.sunDir.value;
		const T = a.sunTransmittance;
		const horizonFade = MathUtils.smoothstep( sunTrue.y, - 0.03, 0.02 );
		const c = sunTrue.y > - 0.07
			? new Color( T[ 0 ], T[ 1 ], T[ 2 ] ).multiplyScalar( SUN_ILLUMINANCE * horizonFade )
			: new Color( 0.6, 0.7, 1.0 ).multiplyScalar( 0.12 * G.night.value );
		G.sunColor.value.copy( c );
		const irr = a.skyIrradiance;
		const nightAmb = 0.012 * G.night.value;
		G.skyIrradiance.value.setRGB( irr[ 0 ] + nightAmb * 0.6, irr[ 1 ] + nightAmb * 0.7, irr[ 2 ] + nightAmb );
		G.horizonColor.value.setRGB( a.horizon[ 0 ], a.horizon[ 1 ], a.horizon[ 2 ] );

	}

	// Requests the city materials' pipelines (shadow and scene passes) with a stand-in box, without waiting
	// for them: the GPU process compiles them during the city build, and precompile() finds them done.
	warmPipelines() {

		const B = new Builder();
		B.box( 'city', 0, - 1000, 0, 1, 1, 1, { tint: [ 1, 1, 1 ], data: [ 0, 0, 0, 0 ] } );
		B.box( 'window', 0, - 1000, 0, 1, 1, 1, { tint: [ 1, 1, 1 ], data: [ 0, 0, 0, 0 ] } );
		const group = new Group();
		// (vehicles: the same vertex layout as the city's)
		for ( const [ key, material ] of [ [ 'city', this.materials.city ], [ 'window', this.materials.window ], [ 'city', this.materials.vehicle ] ] ) {

			const m = new Mesh( B.batches[ key ].build(), material );
			m.castShadow = key === 'city';
			m.receiveShadow = true;
			group.add( m );

		}

		this.scene.add( group );
		const mr = this.engine.meshRenderer;
		GPU.beginFrame();
		mr.precompiling = true;
		try {

			this.shadows.render( this.scene, mr, this.shadows.update( this.camera, G.sunDir.value ) );
			this.sceneRenderer.render();

		} catch ( e ) {

			console.warn( 'pipeline warm-up failed', e );

		}

		mr.precompiling = false;
		GPU.submit();
		this.scene.remove( group );

	}

	async precompile() {

		const mr = this.engine.meshRenderer;
		if ( ! this.post._built ) {

			this.post._build();
			this.post._outW = 0;

		}

		await GPU.pipelinesReady();
		const mode = this.mode, { zoomIndex, focus } = this.sensor;
		mr.precompiling = true;
		try {

			// both backgrounds
			this.frame( 1 / 60 );
			this.setMode( mode === 'IR' ? 'EO' : 'IR' );
			this.frame( 1 / 60 );

		} catch ( e ) {

			console.warn( 'precompile failed', e );

		} finally {

			// An IR to EO round trip can select a different stage on the Apache.
			mr.precompiling = false;
			this.setMode( mode );
			this.sensor.setZoomStage( zoomIndex );
			this.sensor.focus = focus;

		}

		await GPU.pipelinesReady();
		await GPU.queue.onSubmittedWorkDone();

	}

	// ---------------------------------------------------------------- loop

	start() {

		this.engine.start( ( dt ) => this.frame( dt ) );

	}

	frame( dt ) {

		if ( this.paused ) return;
		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		G.dt.value = dt;
		G.time.value += dt;
		this.updateFPS( dt );

		// ---- sensor
		const k = this.keys;
		const kx = ( k.has( 'KeyD' ) || k.has( 'ArrowRight' ) ? 1 : 0 ) - ( k.has( 'KeyA' ) || k.has( 'ArrowLeft' ) ? 1 : 0 );
		const ky = ( k.has( 'KeyW' ) || k.has( 'ArrowUp' ) ? 1 : 0 ) - ( k.has( 'KeyS' ) || k.has( 'ArrowDown' ) ? 1 : 0 );
		const S = this.sensor;
		const oldX = S.spi.x, oldZ = S.spi.z;
		S.update( dt, this.active ? { x: kx, y: ky } : { x: 0, y: 0 } );
		const cv = this.engine.canvas;
		S.applyCamera( this.camera, cv.width / cv.height, this.jolt );
		this.jolt = Math.max( 0, this.jolt - dt );
		this.nextGlitch -= dt;
		if ( this.nextGlitch <= 0 ) {

			this.glitch = 0.18;
			this.nextGlitch = 25 + Math.random() * 35;

		}

		this.glitch = Math.max( 0, this.glitch - dt );

		// shadow cascades around the sensor point
		// fitted to the ground the sensor sees: the view's width W sets the depth slices, so the
		// texels shrink as the operator zooms in (a few cm at VNFOV, metres at WFOV); casters outside
		// the slice toward the sun are kept by the light margin
		const sl = S.slant();
		const W = Math.max( 40, S.viewWidth() );
		this.city.details.update( S.spi.x, S.spi.z, W );
		const sh = this.shadows;
		sh.start = Math.max( 10, sl - W * 1.2 - 40 );
		sh.splits[ 0 ] = sl + W * 1.2 + 40;
		sh.splits[ 1 ] = sl + W * 4 + 200;
		sh.splits[ 2 ] = sl + W * 14 + 1200;
		sh.lightMargin = 150 + W * 0.5;
		// normal offsets in proportion to each cascade's texel (~1.5 texels)
		sh.normalBias[ 0 ] = W * 2.6 / 2048 * 1.5;
		sh.normalBias[ 1 ] = W * 8 / 2048 * 1.5;
		sh.normalBias[ 2 ] = W * 28 / 2048 * 1.5;

		// ---- sky, sun, thermal state
		const weather = this.weather;
		weather.update( S.t, dt, this.theatre, this.settings.timeOfDay );
		if ( this.clouds?.coverage ) this.clouds.coverage.value = weather.cloud;
		this.haze.density.value = weather.haze;
		this.materials.city.uniforms.wetness.value = weather.wet;
		Thermal.fields.extinction.value = ( 1 + weather.obscurity * 1.65 ) / 14000;
		G.windSpeed.value = weather.wind;
		const travel = dt * weather.wind * 1.6, drift = Thermal.fields.drift.value;
		drift.x += G.windDir.value.x * travel;
		drift.z += G.windDir.value.y * travel;
		this.updateSun();
		this.atmosphere.update( dt, this.camera.position.y );
		this.applyAtmosphereReadback();
		if ( this.clouds ) this.clouds.update( dt, this.camera );
		this.environment.update( dt );
		Thermal.update( this.settings.timeOfDay, ( h ) => this.sunDirAt( h ), this.clouds ? this.clouds.coverage.value : 0.2 );
		this.traffic.update( dt );
		if ( this.people ) this.people.update( dt );
		this.strike.update( dt );
		// Slow gusts carry the same dust and smoke seen on both feeds.
		this.fx.update( G.windDir.value, G.windSpeed.value, dt );
		const wind = { x: G.windDir.value.x * G.windSpeed.value * 0.45, z: G.windDir.value.y * G.windSpeed.value * 0.45 };
		this.blast.update( dt, wind, this.camera, G.sunDir.value );
		this.localLights.update( this.camera, dt );

		// ---- render: scene -> post (into the sensor input) -> sensor processing -> canvas
		G.exposure.value = this.settings.exposure;
		updateCameraVelocity( this.camera );
		this.post.lens.update( dt, false );
		if ( this.post.flare ) {

			this.post.flare.setDepthHeight( this.sceneRenderer.sceneRT.height );
			this.post.flare.update( this.camera, dt, { aboveWater: true } );

		}

		this.sensorPost.setSize( cv.width, cv.height );
		this.post.outputTexture = this.sensorPost.input;
		this.post.beginFrame();
		this.lens.updateCamera( this.camera );
		sh.render( this.scene, this.engine.meshRenderer, sh.update( this.camera, G.sunDir.value ) );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		const P = this.sensorPost.params;
		P.time.value = S.t;
		P.weather.value.set( weather.rain, weather.fog, weather.dust, weather.obscurity );
		P.focus.value = S.focus * S.focus * ( 3 - 2 * S.focus );
		P.pol.value = this.pol;
		P.whiteout.value = this.mode === 'IR' ? this.strike.platformFlash() : 0;
		P.glitch.value = this.station ? Math.min( 1, this.glitch * 9 ) : 0;
		P.kick.value = this.strike.kick;
		// EO veil: the air along the slant range (haze density, length), heavier looking toward a low sun
		{

			const slant = Math.hypot( S.spi.x - S.ac.pos.x, S.spi.z - S.ac.pos.z, S.ac.alt );
			const sun = this.atmosphere.sunDir.value;
			const toward = Math.max( 0, - ( ( S.spi.x - S.ac.pos.x ) * sun.x + ( S.spi.z - S.ac.pos.z ) * sun.z ) / Math.max( 1, Math.hypot( S.spi.x - S.ac.pos.x, S.spi.z - S.ac.pos.z ) ) );
			const lowSun = Math.max( 0, 1 - sun.y / 0.35 );
			const v = Math.min( 1, ( 1 - Math.exp( - slant / 26000 * this.haze.density.value ) ) * ( 1 + 0.6 * lowSun * toward ) );
			const angularSpeed = Math.hypot( S.spi.x - oldX, S.spi.z - oldZ ) / Math.max( 0.001, slant * dt );
			const sweep = Math.min( 1, angularSpeed * 20 / S.fov );
			P.motion.value = this.station ? Math.max( sweep, P.motion.value * Math.exp( -dt * 12 ) ) : 0;
			P.veil.value = v * ( 0.9 + 0.1 * Math.sin( S.t * 0.045 ) );
			P.sharp.value = 0.7 - 0.25 * v;
			P.glare.value = Math.max( 0, sun.y > - 0.05 ? 0.25 + 0.55 * lowSun * toward : 0 );

		}
		const imp = this.strike.impactArtefact( cv.width, cv.height );
		if ( imp ) P.imp.value.set( imp.x, imp.y, imp.radius, imp.blocks );
		else P.imp.value.set( 0, 0, 0, 0 );
		P.flash.value = imp?.flash ?? 0;
		// Old pixels no longer line up after a field of view change.
		const channel = this.mode === 'IR' ? this.pol : 2;
		// Remeter after a lighting or sensor change. Both IR polarities share a meter.
		P.remeter.value = this.lastChannel === undefined || this.lastChannel === 2 ? 1 : 0;
		P.persist.value = this.lastChannel === channel && this.lastFov === this.camera.fov ? Math.exp( - dt * ( channel === 2 ? 145 : 94 ) ) : 0;
		this.lastFov = this.camera.fov;
		this.lastChannel = channel;
		this.sensorPost.render();
		if ( this.windshield && this.active ) {

			this.windshield.render( S, this.atmosphere.sunDir.value, this.traffic.vehicles, weather, drift );
			this.deck.updateAttitude( S.ac );
			this.deck.updateCabin( S, this.atmosphere.sunDir.value, this.jolt );

		}
		GPU.submit();

		const K = this.strike;
		const play = K.mode === 'play';
		if ( this.active ) this.comms?.audio.flight( S.ac, weather.wind );
		if ( this.active && play ) this.comms?.update( K );
		const display = {
			sensor: S, mode: this.mode, pol: this.pol, active: this.active && ( play || K.mode === 'free' ), lasing: K.lasing,
			...K.hud(), markpoints: K.markpoints(), splash: K.lastImpact !== undefined ? S.t - K.lastImpact : - 1,
			mission: play || K.mode === 'free' ? S.t - K.startT : 0, airC: Thermal.fields.airK.value - 273.15,
		};
		display.windSpeed = G.windSpeed.value;
		display.weather = weather.label;
		this.hud.draw( display );
		this.recording?.frame();
		if ( this.station && this.active && S.t >= ( this.station.nextDraw || 0 ) ) {

			this.station.update( display );
			this.station.nextDraw = S.t + 0.1;

		}
		if ( this.deck && this.active && S.t >= ( this.deck.nextDraw || 0 ) ) {

			this.deck.update( display );
			this.deck.nextDraw = S.t + 0.08;

		}

	}

	updateFPS( dt ) {

		const f = this._fps || ( this._fps = { acc: 0, n: 0 } );
		f.acc += dt;
		f.n ++;
		if ( f.acc >= 0.5 ) {

			this.fps = f.n / f.acc;
			f.acc = 0;
			f.n = 0;

		}

	}

	// The tracker's view of a target: hidden behind a building on the line of sight from the aircraft, or
	// inside the dust and smoke of a recent strike. Buildings are looked up in a 30 m grid.
	lineOfSight() {

		const cells = new Map(), C = 30;
		for ( const b of this.city.structures ) {

			if ( b.ruin ) continue;
			const r = Math.hypot( b.hu, b.hv );
			for ( let i = Math.floor( ( b.x - r ) / C ); i <= Math.floor( ( b.x + r ) / C ); i ++ ) for ( let j = Math.floor( ( b.z - r ) / C ); j <= Math.floor( ( b.z + r ) / C ); j ++ ) {

				const k = i + ',' + j;
				if ( ! cells.has( k ) ) cells.set( k, [] );
				cells.get( k ).push( b );

			}

		}

		const inside = ( x, y, z ) => {

			for ( const b of cells.get( Math.floor( x / C ) + ',' + Math.floor( z / C ) ) || [] ) {

				if ( y > b.h + 0.9 ) continue;
				const dx = x - b.x, dz = z - b.z;
				if ( Math.abs( dx * b.f.x + dz * b.f.z ) < b.hu && Math.abs( dx * b.n.x + dz * b.n.z ) < b.hv ) return true;

			}

			return false;

		};

		const dir = new Vector3();
		return ( target ) => {

			const p = target.position, K = this.strike;
			// Only the selected rescue beacon supplies a position through buildings.
			if ( K.mode === 'play' && K.rescue?.current.van === target && K.rescue.phase !== 'switch' ) return true;
			const im = K.lastImpactAt;
			// the long-wave IR sees through the dust sooner than the TV camera
			const dust = ( im ? im.s : 0 ) * ( this.mode === 'IR' ? 0.55 : 1 );
			if ( im && this.sensor.t - im.t < dust && Math.hypot( p.x - im.x, p.z - im.z ) < im.r ) return false;
			dir.copy( this.sensor.ac.pos ).sub( p ).normalize();
			for ( let s = 2; s < 80; s += 1.5 ) {

				const y = p.y + 1.2 + dir.y * s;
				if ( y > 30 ) break;
				if ( inside( p.x + dir.x * s, y, p.z + dir.z * s ) ) return false;

			}

			return true;

		};

	}

	// what the tracker can lock onto: vehicles only (people are engaged on a ground point)
	lockables() {

		if ( this.sensor.manualOnly ) return [];
		return this.traffic.vehicles.filter( ( v ) => ! v.escaped );

	}

	// ground point under a screen position (CSS px) or null
	groundAt( px, py ) {

		const r = this.engine.canvas.getBoundingClientRect();
		const v = new Vector3( px / r.width * 2 - 1, - ( py / r.height * 2 - 1 ), 0.5 ).unproject( this.camera );
		const o = this.camera.position;
		const d = v.sub( o ).normalize();
		if ( d.y >= - 1e-4 ) return null;
		const t = - o.y / d.y;
		return { x: o.x + d.x * t, z: o.z + d.z * t };

	}

}
