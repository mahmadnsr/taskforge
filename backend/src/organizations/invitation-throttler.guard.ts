import { Injectable, UnauthorizedException } from '@nestjs/common';
import { GqlThrottlerGuard } from '../common/guards/gql-throttler.guard.js';

@Injectable()
export class InvitationThrottlerGuard extends GqlThrottlerGuard {
  protected async getTracker(request: {
    user?: { id?: unknown };
  }): Promise<string> {
    const userId = request.user?.id;

    if (typeof userId !== 'string' || userId.trim() === '') {
      throw new UnauthorizedException('Authentication required');
    }

    return `user:${userId}`;
  }
}
