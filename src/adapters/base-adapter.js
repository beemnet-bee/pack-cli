/**
 * PACK — build adapter contract.
 * Every output format implements this interface; adapters are independently
 * maintainable and register themselves in the target registry.
 */
import { PackError } from '../core/errors.js';

export class BuildAdapter {
  /** unique adapter id */
  static id = 'base';
  /** target ids this adapter serves: ['apk','aab'] */
  static targets = [];
  /** human label */
  static label = 'Base Adapter';

  constructor(ctx) {
    this.ctx = ctx; // {flags, config, logger, dashboard, detection, metadata, paths}
  }

  /**
   * Can this adapter convert the detected project into its target?
   * @returns {{ok: boolean, reason?: string, suggestions?: string[], planned?: boolean}}
   */
  async checkCompatibility(detection) {
    return { ok: false, reason: 'not implemented', suggestions: [] };
  }

  /**
   * Does this machine have everything the target needs?
   * @returns {Promise<{ok: boolean, missing: Array<{id,label,hint}>}>}
   */
  async checkEnvironment() {
    return { ok: true, missing: [] };
  }

  /** Ordered pipeline steps: [{id, title, run: async (step) => any}] */
  getSteps() {
    return [];
  }

  /**
   * Locate the produced artifact inside the workspace after all steps ran.
   * @returns {Promise<{path: string, isDirectory: boolean, kind: string}>}
   */
  async locateArtifact() {
    throw new PackError('INTERNAL', 'adapter.locateArtifact() is not implemented');
  }

  /** Next-step hints shown in the success panel. */
  nextSteps(artifactInfo) {
    return [];
  }
}

/** Helper: define a step with consistent shape. */
export function step(id, title, run, { skippable = false } = {}) {
  return { id, title, run, skippable };
}
