import { Field, InputType } from '@nestjs/graphql';
import { IsString, MaxLength } from 'class-validator';
import { HasNoControlCharacters, IsNotBlank } from '../../common/validation/input-validation.js';

@InputType()
export class AcceptInvitationInput {
  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters()
  @MaxLength(128)
  token!: string;
}
