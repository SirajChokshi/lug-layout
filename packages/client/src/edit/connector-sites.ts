import type { UnseatableConnectors } from "@brr/catalog";
import {
  UNSEATABLE_CONNECTOR_FLOATS,
  UNSEATABLE_SECTION_FLOATS,
  type KernelEncodedConnectors,
  type ModelConnectors,
  type SnapShapes,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";

const AXES = 3;
const GENDER_MALE = 0;
const NO_CONNECTORS: KernelEncodedConnectors = { count: 0, floats: new Float64Array(0) };

export class ConnectorSites {
  private readonly groups = new Map<string, number>();
  private readonly models = new WeakMap<ModelConnectors, KernelEncodedConnectors>();
  private readonly sites = new WeakMap<UnseatableConnectors, KernelEncodedConnectors>();

  private group(name: string | undefined): number {
    if (name === undefined || name === "") return 0;
    let id = this.groups.get(name);
    if (id === undefined) {
      id = this.groups.size + 1;
      this.groups.set(name, id);
    }
    return id;
  }

  model(model: ModelConnectors, shapes: SnapShapes): KernelEncodedConnectors {
    const known = this.models.get(model);
    if (known !== undefined) return known;
    const all: number[] = [];
    for (let k = 0; k < model.count; k++) if ((model.axis[k] ?? -1) >= 0) all.push(k);
    const encoded = this.encode(model, all, shapes);
    this.models.set(model, encoded);
    return encoded;
  }

  oneOfEachShape(model: ModelConnectors, shapes: SnapShapes): KernelEncodedConnectors {
    const seen = new Set<number>();
    const firsts: number[] = [];
    for (let k = 0; k < model.count; k++) {
      const shape = model.shape[k] ?? 0;
      if ((model.axis[k] ?? -1) < 0 || seen.has(shape)) continue;
      seen.add(shape);
      firsts.push(k);
    }
    return this.encode(model, firsts, shapes);
  }

  private encode(
    model: ModelConnectors,
    connectors: ReadonlyArray<number>,
    shapes: SnapShapes,
  ): KernelEncodedConnectors {
    let length = 0;
    for (const k of connectors) {
      length +=
        UNSEATABLE_CONNECTOR_FLOATS +
        shapes.sectionCount(model.shape[k] ?? 0) * UNSEATABLE_SECTION_FLOATS;
    }
    const floats = new Float64Array(length);
    let f = 0;
    for (const k of connectors) {
      const code = model.axis[k] ?? -1;
      const shape = model.shape[k] ?? 0;
      floats[f] = (model.gender[k] ?? GENDER_MALE) === GENDER_MALE ? 1 : 0;
      floats[f + 1] = (model.origin[k * AXES] ?? 0) / SIXTEENTHS_PER_LDU;
      floats[f + 2] = (model.origin[k * AXES + 1] ?? 0) / SIXTEENTHS_PER_LDU;
      floats[f + 3] = (model.origin[k * AXES + 2] ?? 0) / SIXTEENTHS_PER_LDU;
      floats[f + 4 + (code >> 1)] = (code & 1) === 0 ? 1 : -1;
      floats[f + 7] = shapes.caps(shape);
      floats[f + 8] = shapes.slides(shape) ? 1 : 0;
      floats[f + 9] = this.group(shapes.groupName(shape));
      const first = shapes.firstSection(shape);
      const sections = shapes.sectionCount(shape);
      floats[f + 10] = sections;
      f += UNSEATABLE_CONNECTOR_FLOATS;
      for (let s = first; s < first + sections; s++) {
        floats[f] = shapes.internedCode(s);
        floats[f + 1] = shapes.internedSize(s);
        floats[f + 2] = shapes.span(s);
        f += UNSEATABLE_SECTION_FLOATS;
      }
    }
    return { count: connectors.length, floats };
  }

  tilted(found: UnseatableConnectors | undefined): KernelEncodedConnectors {
    if (found === undefined || found.sites.length === 0) return NO_CONNECTORS;
    const known = this.sites.get(found);
    if (known !== undefined) return known;
    let length = 0;
    for (const site of found.sites) {
      length += UNSEATABLE_CONNECTOR_FLOATS + site.sections.length * UNSEATABLE_SECTION_FLOATS;
    }
    const floats = new Float64Array(length);
    let f = 0;
    for (const site of found.sites) {
      floats[f] = site.male ? 1 : 0;
      floats.set(site.origin, f + 1);
      floats.set(site.axis, f + 4);
      floats[f + 7] = site.caps;
      floats[f + 8] = site.slide ? 1 : 0;
      floats[f + 9] = this.group(site.group);
      floats[f + 10] = site.sections.length;
      f += UNSEATABLE_CONNECTOR_FLOATS;
      for (const section of site.sections) {
        floats[f] = section.code;
        floats[f + 1] = section.size;
        floats[f + 2] = section.length;
        f += UNSEATABLE_SECTION_FLOATS;
      }
    }
    const encoded = { count: found.sites.length, floats };
    this.sites.set(found, encoded);
    return encoded;
  }
}
