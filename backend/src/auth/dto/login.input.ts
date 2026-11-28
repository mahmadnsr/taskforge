import { Field, InputType } from '@nestjs/graphql';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MaxLength,
} from 'class-validator';
import { HasNoControlCharacters } from '../../common/validation/input-validation.js';

@InputType()
export class LoginInput {
  @Field()
  @IsEmail()
  @MaxLength(254)
  @HasNoControlCharacters()
  email!: string;

  @Field()
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password!: string;
}
