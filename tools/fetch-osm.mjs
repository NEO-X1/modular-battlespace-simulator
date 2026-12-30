// Downloads the real street network and building outlines of a theatre's city from OpenStreetMap
// (© OpenStreetMap contributors, ODbL) through the Overpass API, in local metres:
//   node tools/fetch-osm.mjs --map <city id from src/data/Theatres.js>
//
// public/maps/<map>.json
//   { centre: { lat, lon }, half, roads: [ { cls, name, width, pts: [ [ x, z ], ... ], nodes: [ osm node ids ] } ],
//     buildings: [ { pts: [ [ x, z ], ... ], levels, kind } ] }
// x east, z south (the HUD's convention: lat = lat0 - z / 111320), metres from the centre.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_THEATRE, THEATRES } from '../src/data/Theatres.js';

const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const ai = process.argv.indexOf( '--map' );
const MAP = ai > 0 ? process.argv[ ai + 1 ] : DEFAULT_THEATRE;
if ( ! Object.hasOwn( THEATRES, MAP ) ) throw new Error( `unknown map ${ MAP }: ${ Object.keys( THEATRES ).join( ', ' ) }` );
const OUT = path.join( HERE, `../public/maps/${ MAP }.json` );
const { lat, lon } = THEATRES[ MAP ];
const CENTRE = { lat, lon };
const HALF = 1300; // m

const mLat = 111320, mLon = 111320 * Math.cos( CENTRE.lat * Math.PI / 180 );
const bbox = [ CENTRE.lat - HALF / mLat, CENTRE.lon - HALF / mLon, CENTRE.lat + HALF / mLat, CENTRE.lon + HALF / mLon ].map( ( v ) => v.toFixed( 5 ) ).join( ',' );
const query = `[out:json][timeout:120];(way["highway"](${ bbox });way["building"](${ bbox }););out geom;`;

// the raw answer is cached in tools/.raw/osm[-<map>].json (if Node can't reach Overpass, fetch it with curl:
//   node tools/fetch-osm.mjs --map <map> --query   prints the query; POST it as data= to the interpreter)
const RAW = path.join( HERE, '.raw', `osm-${ MAP }.json` );
if ( process.argv.includes( '--query' ) ) {

	console.log( query );
	process.exit( 0 );

}

let data;
if ( fs.existsSync( RAW ) ) data = JSON.parse( fs.readFileSync( RAW, 'utf8' ) );
else {

	const res = await fetch( 'https://overpass-api.de/api/interpreter', {
		method: 'POST',
		headers: { 'User-Agent': 'MQ9-sim-mapfetch/0.1', Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
		body: 'data=' + encodeURIComponent( query ),
	} );
	if ( ! res.ok ) throw new Error( 'Overpass: ' + res.status );
	data = await res.json();
	fs.mkdirSync( path.dirname( RAW ), { recursive: true } );
	fs.writeFileSync( RAW, JSON.stringify( data ) );

}

const local = ( g ) => [ +( ( g.lon - CENTRE.lon ) * mLon ).toFixed( 2 ), +( ( CENTRE.lat - g.lat ) * mLat ).toFixed( 2 ) ];

// carriageway widths (m) by class, when OSM gives none
const WIDTH = { trunk: 18, trunk_link: 8, primary: 16, primary_link: 7, secondary: 13, secondary_link: 7, tertiary: 10, tertiary_link: 6, residential: 7, unclassified: 7, living_street: 5, service: 4.5, pedestrian: 5, track: 3.5 };
const roads = [], buildings = [];
for ( const e of data.elements ) {

	if ( e.type !== 'way' || ! e.geometry ) continue;
	const t = e.tags || {};
	if ( t.highway ) {

		if ( ! WIDTH[ t.highway ] ) continue; // footways, paths, steps
		const w = parseFloat( t.width ) || WIDTH[ t.highway ] * ( t.lanes ? Math.max( 0.8, Math.min( 1.6, t.lanes / 2 ) ) : 1 );
		roads.push( { cls: t.highway, name: t.name || '', width: +w.toFixed( 1 ), oneway: t.oneway === 'yes', pts: e.geometry.map( local ), nodes: e.nodes } );

	} else if ( t.building ) {

		const pts = e.geometry.map( local );
		if ( pts.length > 3 && pts[ 0 ][ 0 ] === pts[ pts.length - 1 ][ 0 ] && pts[ 0 ][ 1 ] === pts[ pts.length - 1 ][ 1 ] ) pts.pop();
		buildings.push( { pts, levels: parseInt( t[ 'building:levels' ] ) || 0, kind: t.building } );

	}

}

fs.mkdirSync( path.dirname( OUT ), { recursive: true } );
fs.writeFileSync( OUT, JSON.stringify( { source: '© OpenStreetMap contributors (ODbL)', centre: CENTRE, half: HALF, roads, buildings } ) );
const count = {};
for ( const r of roads ) count[ r.cls ] = ( count[ r.cls ] || 0 ) + 1;
console.log( `${ roads.length } roads, ${ buildings.length } buildings -> ${ path.relative( process.cwd(), OUT ) } (${ ( fs.statSync( OUT ).size / 1024 ).toFixed( 0 ) } kB)` );
console.log( JSON.stringify( count ) );
