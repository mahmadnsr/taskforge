import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { InvitationsService } from './invitations.service.js';
import { OrganizationInvitation } from './entities/organization-invitation.entity.js';
import { Organization } from './entities/organization.entity.js';
import { InviteMemberInput } from './dto/invite-member.input.js';
import { AcceptInvitationInput } from './dto/accept-invitation.input.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { InvitationThrottlerGuard } from './invitation-throttler.guard.js';

@Resolver(() => OrganizationInvitation)
export class InvitationsResolver {
  constructor(private invitationsService: InvitationsService) {}

  @Throttle({
    default: {
      limit: 5,
      ttl: 60_000,
    },
  })
  @Mutation(() => OrganizationInvitation)
  @UseGuards(JwtAuthGuard, InvitationThrottlerGuard)
  inviteMember(
    @CurrentUser() user: { id: string },
    @Args('input') input: InviteMemberInput,
  ) {
    return this.invitationsService.inviteMember(user.id, input);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Mutation(() => Organization)
  @UseGuards(JwtAuthGuard)
  acceptInvitation(
    @CurrentUser() user: { id: string },
    @Args('input') input: AcceptInvitationInput,
  ) {
    return this.invitationsService.acceptInvitation(user.id, input.token);
  }
}
