export interface HeldSeamRows {
  count: number;
  owner: Uint32Array;
  met: Int32Array;
  places: Int32Array;
  endsJoined: Int32Array;
  endsMissed: Int32Array;
  missPinned: Uint8Array;
  missAlongLdu: Int32Array;
  missAsideLdu: Int32Array;
  missPlates: Int32Array;
}

import { LAYOUT_ASK, type LatticePose, type ModelConnectors } from "@brr/domain";
import type { LayoutLink } from "../layout/layout-link.ts";

const NO_MOVING = -1;

export class HeldSeam {
  private readonly seam = {
    count: 0,
    owner: new Uint32Array(0),
    met: new Int32Array(0),
    places: new Int32Array(0),
    endsJoined: new Int32Array(0),
    endsMissed: new Int32Array(0),
    missPinned: new Uint8Array(0),
    missAlongLdu: new Int32Array(0),
    missAsideLdu: new Int32Array(0),
    missPlates: new Int32Array(0),
  };

  constructor(private readonly link: LayoutLink) {}

  read(model: ModelConnectors, pose: LatticePose, except: number | null): HeldSeamRows {
    const heldTrack = model.trackEndCount > 0;
    const words = this.link.request();
    words.push(this.link.modelId(model));
    words.pose(pose);
    words.push(except ?? NO_MOVING);
    words.push(heldTrack ? 1 : 0);
    const answer = this.link.ask(LAYOUT_ASK.seam);
    const count = answer.next();
    const seam = this.seam;
    seam.count = count;
    if (seam.owner.length < count) {
      seam.owner = new Uint32Array(count);
      seam.met = new Int32Array(count);
      seam.places = new Int32Array(count);
      seam.endsJoined = new Int32Array(count);
      seam.endsMissed = new Int32Array(count);
      seam.missPinned = new Uint8Array(count);
      seam.missAlongLdu = new Int32Array(count);
      seam.missAsideLdu = new Int32Array(count);
      seam.missPlates = new Int32Array(count);
    }
    for (let k = 0; k < count; k++) {
      seam.owner[k] = answer.next();
      seam.met[k] = answer.next();
      seam.places[k] = answer.next();
      seam.endsJoined[k] = answer.next();
      seam.endsMissed[k] = answer.next();
      seam.missPinned[k] = answer.next();
      seam.missAlongLdu[k] = answer.next();
      seam.missAsideLdu[k] = answer.next();
      seam.missPlates[k] = answer.next();
    }
    return seam;
  }
}
