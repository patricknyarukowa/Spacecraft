import { describe, expectTypeOf, it } from 'vitest';
import type { HealthResponse, paths } from './api.generated';

// Type-level contract checks: these fail to compile if the generated API types drift
// in a way the frontend depends on.
describe('generated API types', () => {
  it('describes the health response', () => {
    expectTypeOf<HealthResponse>().toEqualTypeOf<{ status: string }>();
  });

  it('exposes the readiness operation', () => {
    expectTypeOf<
      paths['/health/ready']['get']['responses']['200']['content']['application/json']
    >().toEqualTypeOf<HealthResponse>();
  });
});
