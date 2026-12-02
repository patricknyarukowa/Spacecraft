import { HttpErrorResponse, type HttpInterceptorFn, type HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, from, switchMap, throwError } from 'rxjs';
import { API_CONFIG, type ApiConfig } from '../api-config';
import { AuthService, SKIP_AUTH, SKIP_REFRESH } from './auth.service';

function isApiRequest(request: HttpRequest<unknown>, config: ApiConfig): boolean {
  return request.url.startsWith(`${config.baseUrl}/api/`);
}

/** Attaches the in-memory access token to API requests only, never to third-party URLs. */
export const authInterceptor: HttpInterceptorFn = (request, next) => {
  if (request.context.get(SKIP_AUTH) || request.headers.has('Authorization')) {
    return next(request);
  }
  if (!isApiRequest(request, inject(API_CONFIG))) {
    return next(request);
  }
  const token = inject(AuthService).accessToken();
  return next(token ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : request);
};

/**
 * On a 401 from an API call made with a session, refreshes once (single-flight) and retries the request once.
 * Must run before {@link authInterceptor} so the retry picks up the new token.
 */
export const refreshInterceptor: HttpInterceptorFn = (request, next) => {
  if (request.context.get(SKIP_REFRESH) || !isApiRequest(request, inject(API_CONFIG))) {
    return next(request);
  }
  const auth = inject(AuthService);
  return next(request).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401 || !auth.isAuthenticated()) {
        return throwError(() => error);
      }
      return from(auth.refresh()).pipe(
        switchMap((refreshed) => (refreshed ? next(request) : throwError(() => error))),
      );
    }),
  );
};

/** Interceptors in the order they must be registered with `withInterceptors`. */
export const authInterceptors: HttpInterceptorFn[] = [refreshInterceptor, authInterceptor];
