// The aircraft's weapons. Each is data the sortie (Strike.js) reads: how it is guided, how it
// flies, how big its blast looks (`mag`, `style`: Strike.explode), what it destroys and how far its
// collateral reaches.
//
//   guide   'laser'  semi-active laser: flies to the laser spot (the sensor point of interest) once lased
//                    (from `lase` of its flight on); the operator keeps the crosshair on the target to impact
//           'gps'    INS / GPS: flies to the coordinates of the SPI at release; a moving target escapes it
//           'gun'    a shell: ballistic to the SPI at the trigger, with the fire control's lead on a tracked
//                    mover; bursts (`rate` s apart), each with its own aiming error (`bias` rad, walk the
//                    rounds in) and the dispersion of every round (`disp` rad)
//   speed   mean speed along the slant (m/s): time of flight = max( tofMin, slant / speed ); a shell slows:
//           slant / ( speed - decel x slant )
//   loft    height of the trajectory's control point above the straight line (m, at 6 km; less closer);
//           a shell: a fraction of the slant
//   cep     scatter of the impact point (m, one sigma per axis x 0.85)
//   veh     vehicles: d < k: `dk` damage (1 destroys), d < p: `dp` (undefined: 60 % destroyed, else disabled),
//           d < f: drivers flee; damage adds up
//   ppl     people: d < k killed, d < p half of them, d < f flee / take cover
//   cde     collateral estimate radius for vehicles and people; cdeB for structures (footprint distance)
//   civB    a civilian structure counts as hit inside this footprint distance
//   cache   damage to a target building by footprint distance (its hp is 1.5)
//   dc      danger close: friendlies inside this range need the ground commander's consent (confirm)
//   obscure the strike's dust hides what is inside `r` m for `s` s (the long-wave IR sees through sooner)
//   crater  crater radius on the ground / on a roof
export const WEAPONS = {

	HF: {
		name: 'AGM-114R', label: 'HELLFIRE', short: 'HF', guide: 'laser', lase: 0, speed: 560, tofMin: 6, loft: 900, cep: 0.9,
		mag: 1, style: 'missile', slew: [ 45, 12 ], call: 'RIFLE.',
		veh: { k: 4.5, p: 11, f: 70 }, ppl: { k: 8, p: 14, f: 70 }, cde: 15, cdeB: 4, civB: 1.2, dc: 150,
		cache: ( fd ) => fd < 1.5 ? 1 : fd < 6 ? 0.3 : 0, obscure: { s: 7, r: 18 }, crater: [ 1.7, 1.0 ],
	},

	GBU12: {
		name: 'GBU-12', label: 'PAVEWAY II', short: 'GBU', guide: 'laser', lase: 0.42, speed: 315, tofMin: 12, loft: 300, cep: 2.6,
		mag: 2.4, style: 'bomb', slew: [ 24, 8 ], call: 'WEAPON AWAY.',
		veh: { k: 16, p: 32, f: 110 }, ppl: { k: 22, p: 40, f: 140 }, cde: 45, cdeB: 22, civB: 6, dc: 425,
		cache: ( fd ) => fd < 6 ? 3 : fd < 16 ? 1.2 : fd < 28 ? 0.35 : 0, obscure: { s: 12, r: 30 }, crater: [ 4.2, 2.6 ],
	},

	GBU38: {
		name: 'GBU-38', label: 'JDAM', short: 'JDM', guide: 'gps', lase: 1, speed: 320, tofMin: 12, loft: 320, cep: 3.0,
		mag: 2.4, style: 'bomb', call: 'WEAPON AWAY.',
		veh: { k: 16, p: 32, f: 110 }, ppl: { k: 22, p: 40, f: 140 }, cde: 45, cdeB: 22, civB: 6, dc: 425,
		cache: ( fd ) => fd < 6 ? 3 : fd < 16 ? 1.2 : fd < 28 ? 0.35 : 0, obscure: { s: 12, r: 30 }, crater: [ 4.2, 2.6 ],
	},

	// AH-64: the M230 chain gun, 30 mm HEDP (M789), 625 rounds a minute, in the chin turret
	M230: {
		name: 'M230', label: '30MM HEDP', short: 'GUN', guide: 'gun', speed: 805, decel: 0.085, tofMin: 0.3, loft: 0.012,
		disp: 0.0022, bias: 0.0015, rate: 0.096, cep: 0, mag: 0.2, style: 'gun',
		veh: { k: 1.5, p: 4, f: 45, dk: 0.3, dp: 0.07 }, ppl: { k: 2, p: 6, f: 50 }, cde: 12, cdeB: 1.5, civB: 0.4, dc: 150,
		cache: ( fd ) => fd < 1.2 ? 0.05 : 0, obscure: { s: 0, r: 0 }, crater: null,
	},

};

export const isLaser = ( W ) => W.guide === 'laser';
