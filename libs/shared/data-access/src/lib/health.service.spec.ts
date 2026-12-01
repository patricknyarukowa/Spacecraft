import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiUrl, provideApiConfig } from './api-config';
import { HealthService } from './health.service';

describe('HealthService', () => {
  let service: HealthService;
  let http: HttpTestingController;

  function setup(baseUrl = '') {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideApiConfig({ baseUrl })],
    });
    service = TestBed.inject(HealthService);
    http = TestBed.inject(HttpTestingController);
  }

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  describe('with a same-origin API', () => {
    beforeEach(() => setup());

    it('starts unknown', () => {
      expect(service.status()).toBe('unknown');
    });

    it('reports online when the API is ready', () => {
      service.check();
      http.expectOne('/health/ready').flush({ status: 'Healthy' });

      expect(service.status()).toBe('online');
      expect(service.isOnline()).toBe(true);
    });

    it('reports degraded on 503 (API up, dependency down)', () => {
      service.check();
      http
        .expectOne('/health/ready')
        .flush({ status: 'Unhealthy' }, { status: 503, statusText: 'Service Unavailable' });

      expect(service.status()).toBe('degraded');
    });

    it('reports offline when the API is unreachable', () => {
      service.check();
      http.expectOne('/health/ready').error(new ProgressEvent('error'), { status: 0 });

      expect(service.status()).toBe('offline');
    });

    it('polls on an interval until stopped', () => {
      vi.useFakeTimers();
      service.start(1000);
      http.expectOne('/health/ready').flush({ status: 'Healthy' });

      vi.advanceTimersByTime(1000);
      http.expectOne('/health/ready').flush({ status: 'Healthy' });

      service.stop();
      vi.advanceTimersByTime(5000);
      http.expectNone('/health/ready');
    });
  });

  it('prefixes the configured origin for the mobile app', () => {
    setup('https://api.spacecraft.example');
    service.check();
    http.expectOne('https://api.spacecraft.example/health/ready').flush({ status: 'Healthy' });
    expect(service.status()).toBe('online');
  });
});

describe('provideApiConfig', () => {
  it.each(['', 'https://api.example.com', 'http://10.0.2.2:5180', 'http://localhost:5180'])(
    'accepts %j',
    (baseUrl) => {
      expect(() => provideApiConfig({ baseUrl })).not.toThrow();
    },
  );

  it.each([
    'http://api.example.com',
    'https://api.example.com/',
    'https://api.example.com/v1',
    'javascript:alert(1)',
  ])('rejects %j', (baseUrl) => {
    expect(() => provideApiConfig({ baseUrl })).toThrow();
  });

  it('joins origin and path', () => {
    expect(apiUrl({ baseUrl: 'https://a.example' }, '/health/live')).toBe('https://a.example/health/live');
  });
});
