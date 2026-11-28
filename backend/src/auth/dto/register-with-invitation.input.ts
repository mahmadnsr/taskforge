import { Field, InputType } from '@nestjs/graphql';
import {
  IsEmail,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  HasNoControlCharacters,
  IsNotBlank,
  IsUtf8ByteLength,
} from '../../common/validation/input-validation.js';

@InputType()
export class RegisterWithInvitationInput {
  @Field()
  @IsString()
  @IsNotBlank()
  @Matches(/^[\p{L}\p{M}]+(?: +[\p{L}\p{M}]+)*$/u)
  @MaxLength(60)
  name!: string;

  @Field()
  @IsEmail()
  @MaxLength(254)
  @HasNoControlCharacters()
  email!: string;

  @Field()
  @IsString()
  @MinLength(8)
  @IsUtf8ByteLength(8, 72)
  @HasNoControlCharacters()
  password!: string;

  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters()
  @MaxLength(128)
  invitationToken!: string;
}
