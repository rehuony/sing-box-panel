/**
 * Land and water on a one-degree grid from 79.5° north to 55.5° south,
 * derived from Natural Earth's 1:110m land polygons (public domain): one row
 * a line of latitude, run-length coded in base 64, the runs alternating water
 * and land from 179.5° west; a run of 63 continues into the next character.
 * A row leaves out its last run, water or land, which goes on to its end.
 */
const MASK = [
  '_c18n7Luf_4721._5256131j2Qwb_f5.Z3334192312a6Rx433_f4.W93232141j8O11y1L5ue.Z11b11192dkF_c7ppn813.U46',
  '3g21cnC_b5qrr1.Ta8244152clz_c4c1aC45d2.Sh13393fjy_b4d421131Mb711.02S32f43133jfy_b4b_02js.jdk1af553ld',
  'u12I9o2a61_n.ho4g2g29452cc31rFhf1a5261_w19.02cQ13155317245aeqFp525m1.05b_k422a9lLr322p1.0a422_h8d7kb',
  '152ss111.093_i12711822agdaqa3a5.52741_a244ddch9ob3c1__g.926_a332198dak3qc2__v.f_a82421225g8Mc3__w.e_',
  'af7m7Lc4__a331a.d11_8g9n3Md3__969.i912aJh932_6e5_-1554.l511eJffW293265_Vh4.m213gIffT5c11511221_Rh6.k',
  '2nL812gT4a3154_Si7.h4pO6iR5a67_Ri7.f1v11N2nM9862_Xi6.d1x11N3nK4246__911d4.M12M2nK4172__dd3.Q_9K2362_',
  '_c12c2.Q_612P42__e12b1.RY3244Q__h12.TZ56M__j21.TY66O__g31.UZ21WC2c3_m41.U_1Xv3f4_m.UV13-e2e51394_m62',
  '.US41Ug342db83_l65.TTZc61134ad74_g94.USZc61243a35485_da1.UP_1a7244161o3_517b2.UO_298261333n4_32223c2',
  '.VM_39f2342n5_174a3.VL_48e2633n4_2124393.WK_725ah31_q5465.XJ_714cd2712_l6438.XI_7ip_l6237.-D_8jo_n96',
  '._0B_8o53c_n92._0A_8q47322_p81._121w_8__6._211j1453_8W2_9._311gd3_5Z2_8._231ee3_4L1e3_6._421df2_3M2e',
  '421_0._512cg1_2O2f321-._522bj1-O2f23aQ21._6229_jQ2l9N32._b8e6ZS2l9K51._b97373YS2kbj3k._b96494VS2kee5',
  'f31.o1O954e4QS4hfc8d32._d916a13611OS3ggbac31b1._fe_9T3ehabdd3._ib_8U3bk9cec2._o9_4V39m7hbb2._p9_3W27',
  'o6ibb2._r7_3_1s5ibb4._u4_3Zv5i219b112._v2a5RX62o5i236d112._v37a14K_3p4i154b124._w3222fL_2p311h251c13',
  '211._x41jL_0r121h2h154._z22kJ_0u2h2l5._DlKYv2i2e262._DpHa5IK143c4._DrH1dGM224a5._DrZBO22395._CtYAP77',
  '7._CtXAS55a82._BuXzT5592522._p1axVyV459912112._AASxW647257331._ADQvY63723a315._AGOt-461132431132b._A',
  'IMt_03d4cb52._AKLr_22d121f914._AKLr_3421m13a71._BJMr_47h16a._CIMr_971322b1142291._CIMr_g141m491._DGN',
  's_j1p2._DFPr_q11191._EDPs81_h751._FBPt72_h743._FBPt63_c31754._GAPt55_ad45._IyPs46_af35x._JxPq66_9ov2',
  '._KwPp75_ao._LuRm95_9r._LuRm95_5wf1._LtTl85_4zf1._LsUm75_3B._KqXm75_2C._KoZl93_3D._Kn_0ic1_5D._Kn_0i',
  '_hE._Kn_0i_iE._Km_2h_iE._Jm_4f_kD._Jm_4e_lC._Jl_6c_mC._Jk_7b_nc7j._Jj_89_p9bh._Ji_a3_u4g11e._Ig___5e',
  'm2._Ig___8ao2._Hh___8ap1._Hg___b212r4._Hc___L3._Hc___M2._H9___l4n4._Ha___k3n3._I8___m1m4._H9___I4._G',
  '8___J4._G8___J3._G9._Fa._F8__b1._F7._G683._G7._H6._J6t1._L3',
].join('');

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
const COLUMNS = 360;

let rows: Float32Array[] | null = null;

function decode(): Float32Array[] {
  return MASK.split('.').map((row) => {
    const cells = new Float32Array(COLUMNS);
    let x = 0;
    let value = 0;
    let run = 0;
    for (const char of row) {
      const digit = DIGITS.indexOf(char);
      run += digit;
      if (digit === 63) continue;
      for (let index = 0; index < run && x < COLUMNS; index++) cells[x++] = value;
      value ^= 1;
      run = 0;
    }
    return cells.fill(value, x);
  });
}

const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

/** How much of the point at latitude and longitude, in degrees, is land: 0 to 1. */
export function landAt(latitude: number, longitude: number): number {
  rows ??= decode();
  const row = 79.5 - latitude;
  const column = longitude + 179.5;
  if (row < -0.5 || row > rows.length - 0.5) return 0;
  const top = Math.max(0, Math.floor(row));
  const bottom = Math.min(rows.length - 1, top + 1);
  const left = Math.floor(column);
  const down = clamp(0, row - top, 1);
  const across = column - left;
  const wrap = (index: number) => ((index % COLUMNS) + COLUMNS) % COLUMNS;
  const at = (line: Float32Array) => line[wrap(left)]! * (1 - across) + line[wrap(left + 1)]! * across;
  return at(rows[top]!) * (1 - down) + at(rows[bottom]!) * down;
}
