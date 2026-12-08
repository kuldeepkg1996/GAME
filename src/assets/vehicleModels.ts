/**
 * Static model map (Metro only bundles literal require() paths). Keys match vehicleCatalog ids;
 * the .glb files are produced by `npm run gen:assets`.
 */
import type { VehicleId } from '../types/game';

export const VEHICLE_MODELS: Record<VehicleId, number> = {
  interceptor: require('./models/car.glb'),
  valkyrie: require('./models/bike.glb'),
  bmw_m4: require('./models/bmw_m4.glb'),
  audi_r8: require('./models/audi_r8.glb'),
  porsche_911ts: require('./models/porsche_911ts.glb'),
  amg_gt_bs: require('./models/amg_gt_bs.glb'),
  bmw_s1000rr: require('./models/bmw_s1000rr.glb'),
  ducati_v4s: require('./models/ducati_v4s.glb'),
  kawasaki_h2: require('./models/kawasaki_h2.glb'),
  yamaha_r1: require('./models/yamaha_r1.glb'),
};
