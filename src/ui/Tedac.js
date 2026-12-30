// The Apache copilot-gunner's TEDAC (TADS Electronic Display and Control) round the sensor video.
//
// The model: "AH-64D TEDAC" by jokesforboats (Sketchfab, CC-BY 4.0; public/cockpit/CREDITS.md), rendered
// straight-on in Blender (Cycles, the screen a holdout) into public/cockpit/tedac.png: a square frame image,
// transparent where the screen is. The positions below were measured from that render by projecting the model's
// screen plane and every key, rocker and knob into it (fractions of the image, x right, y down; boxes are
// centre x, centre y, width, height).
//
// The bezel's own controls do their real jobs where the game has one: TAD (the TADS video: FLIR / DTV), the LEV and
// GAIN knobs (the FLIR's level and gain: upper half +, lower half -), SYM / BRT / CON (symbology brightness, display
// brightness, contrast), EL and AZ (slew the TADS a little), R/F (the field of view here), the asterisk (the image
// auto-tracker), DAY / NT (symbology for day or night). The four keys under the screen are soft keys: their labels
// are drawn on the display above them (ApacheHud: SOFT_X).
export const TEDAC = {
	image: 'cockpit/tedac.png',
	screen: [ 0.218, 0.218, 0.782, 0.782 ],
	controls: [
		{ id: 'tad', box: [ 0.252, 0.135, 0.072, 0.037 ], title: 'TAD: TADS video, FLIR / DTV' },
		{ id: 'daynt', box: [ 0.748, 0.110, 0.05, 0.05 ], title: 'DAY / NT: symbology for day or night' },
		{ id: 'lev+', box: [ 0.107, 0.278, 0.05, 0.025 ], title: 'LEV: level up' },
		{ id: 'lev-', box: [ 0.107, 0.303, 0.05, 0.025 ], title: 'LEV: level down' },
		{ id: 'gain+', box: [ 0.107, 0.413, 0.05, 0.025 ], title: 'GAIN: up' },
		{ id: 'gain-', box: [ 0.107, 0.438, 0.05, 0.025 ], title: 'GAIN: down' },
		{ id: 'rf+', box: [ 0.136, 0.554, 0.057, 0.044 ], title: 'R/F up: narrower field of view' },
		{ id: 'rf-', box: [ 0.136, 0.598, 0.057, 0.044 ], title: 'R/F down: wider field of view' },
		{ id: 'el+', box: [ 0.133, 0.698, 0.057, 0.045 ], title: 'EL up: slew the TADS' },
		{ id: 'el-', box: [ 0.133, 0.743, 0.057, 0.045 ], title: 'EL down: slew the TADS' },
		{ id: 'sym+', box: [ 0.868, 0.270, 0.057, 0.045 ], title: 'SYM: symbology brighter' },
		{ id: 'sym-', box: [ 0.868, 0.316, 0.057, 0.045 ], title: 'SYM: symbology dimmer' },
		{ id: 'brt+', box: [ 0.868, 0.405, 0.057, 0.045 ], title: 'BRT: display brighter' },
		{ id: 'brt-', box: [ 0.868, 0.451, 0.057, 0.045 ], title: 'BRT: display dimmer' },
		{ id: 'con+', box: [ 0.868, 0.555, 0.057, 0.045 ], title: 'CON: more contrast' },
		{ id: 'con-', box: [ 0.868, 0.601, 0.057, 0.045 ], title: 'CON: less contrast' },
		{ id: 'star', box: [ 0.867, 0.725, 0.056, 0.055 ], title: 'Image auto-tracker' },
		{ id: 'az-', box: [ 0.222, 0.874, 0.045, 0.057 ], title: 'AZ left: slew the TADS' },
		{ id: 'az+', box: [ 0.268, 0.874, 0.045, 0.057 ], title: 'AZ right: slew the TADS' },
		{ id: 'b1', box: [ 0.379, 0.874, 0.054, 0.056 ], title: 'Soft key 1' },
		{ id: 'b2', box: [ 0.494, 0.874, 0.054, 0.056 ], title: 'Soft key 2' },
		{ id: 'b3', box: [ 0.615, 0.874, 0.054, 0.056 ], title: 'Soft key 3' },
		{ id: 'b4', box: [ 0.738, 0.874, 0.055, 0.056 ], title: 'Soft key 4' },
	],
};

// the soft keys' positions across the screen (fractions of its width): where their labels go
export const SOFT_X = [ 0.379, 0.494, 0.615, 0.738 ].map( ( x ) => ( x - TEDAC.screen[ 0 ] ) / ( TEDAC.screen[ 2 ] - TEDAC.screen[ 0 ] ) );
