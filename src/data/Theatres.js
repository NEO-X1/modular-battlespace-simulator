// Where the sortie flies. Each theatre is a real city from OpenStreetMap (public/maps/<map>.json, built by
// `node tools/fetch-osm.mjs --map <map>`; same centres there), with its own sun latitude, ground elevation,
// climate (the thermal model's air temperature) and look (building styles, tints, ground).
//
//   climate  base (K) daily mean air temperature, amp (K) half its daily swing (warmest mid afternoon)
//   look     styles: weights of the detailed buildings' styles (Building.js: concrete, plaster, stone);
//            tint: multiplies the walls' colours; ground: the bare ground's tint
export const DEFAULT_THEATRE = 'raqqa';
export const THEATRES = {

	raqqa: {
		name: 'RAQQA', map: 'raqqa',
		lat: 35.9575, lon: 39.0100, elevFt: 820,
		climate: { base: 287, amp: 6 },
		look: { roofShade: 0.19, solar: 0.37, palms: 0.29, gardens: 0.32, styles: { stone: 0.1, plaster: 0.3, concrete: 0.6 }, tint: [ 0.98, 0.96, 0.92 ], ground: [ 0.6, 0.56, 0.49 ] },
	},

	mogadishu: {
		name: 'MOGADISHU', map: 'mogadishu',
		lat: 2.0490, lon: 45.3230, elevFt: 100,
		climate: { base: 301, amp: 3 },
		look: { roofShade: 0.48, solar: 0.17, palms: 0.78, gardens: 0.55, styles: { stone: 0.05, plaster: 0.6, concrete: 0.35 }, tint: [ 1.02, 1, 0.97 ], ground: [ 0.66, 0.55, 0.43 ] },
	},

	kandahar: {
		name: 'KANDAHAR', map: 'kandahar',
		lat: 31.6150, lon: 65.7050, elevFt: 3310,
		climate: { base: 285, amp: 8.5 },
		look: { roofShade: 0.17, solar: 0.22, palms: 0.08, gardens: 0.28, styles: { stone: 0.15, plaster: 0.75, concrete: 0.1 }, tint: [ 0.86, 0.76, 0.62 ], ground: [ 0.6, 0.53, 0.44 ] },
	},

	aleppo: {
		name: 'ALEPPO', map: 'aleppo',
		lat: 36.2160, lon: 37.1370, elevFt: 1250,
		climate: { base: 289, amp: 6 },
		look: { roofShade: 0.25, solar: 0.32, palms: 0.07, gardens: 0.23, styles: { stone: 0.62, plaster: 0.13, concrete: 0.25 }, tint: [ 1.04, 0.99, 0.9 ], ground: [ 0.55, 0.51, 0.45 ] },
	},

	herat: {
		name: 'HERAT', map: 'herat',
		lat: 34.3520, lon: 62.2010, elevFt: 3020,
		climate: { base: 288, amp: 9 },
		look: { roofShade: 0.13, solar: 0.28, palms: 0.03, gardens: 0.35, styles: { stone: 0.27, plaster: 0.61, concrete: 0.12 }, tint: [ 1, 0.83, 0.67 ], ground: [ 0.65, 0.51, 0.4 ] },
	},

	sanaa: {
		name: 'SANA’A', map: 'sanaa',
		lat: 15.3580, lon: 44.2010, elevFt: 7380,
		climate: { base: 291, amp: 8 },
		look: { roofShade: 0.21, solar: 0.47, palms: 0.06, gardens: 0.23, styles: { stone: 0.62, plaster: 0.26, concrete: 0.12 }, tint: [ 1.02, 0.8, 0.66 ], ground: [ 0.63, 0.51, 0.42 ] },
	},

	'panama-city': {
		name: 'PANAMA CITY', map: 'panama-city',
		lat: 9.0030, lon: -79.5200, elevFt: 150,
		climate: { base: 300, amp: 4 },
		look: { roofShade: 0.53, solar: 0.15, palms: 0.86, gardens: 0.83, styles: { stone: 0.03, plaster: 0.47, concrete: 0.5 }, tint: [ 1.04, 1.06, 1.05 ], ground: [ 0.43, 0.47, 0.35 ] },
	},

};
