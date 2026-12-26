import type { DirectionalLightShadow, Node } from "three/webgpu";
import { float, PCFShadowFilter, reference, renderGroup } from "three/tsl";

export function sampleShadowsOnlyWhileShown(shadow: DirectionalLightShadow): void {
  const strength = reference("intensity", "float", shadow).setGroup(renderGroup);
  const filterNode = (inputs: unknown): Node<"float"> => {
    const softShadow: Node<"float"> = Reflect.apply(PCFShadowFilter, undefined, [inputs]);
    return strength.greaterThan(0).select(softShadow, float(1));
  };
  Object.assign(shadow, { filterNode });
}
