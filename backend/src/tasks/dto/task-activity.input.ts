import { Field, ID, InputType, Int } from '@nestjs/graphql';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { CURSOR_MAX_LENGTH, HasNoControlCharacters } from '../../common/validation/input-validation.js';

@InputType()
export class TaskActivityInput {
  @Field(() => ID) @IsUUID() organizationId!: string;
  @Field(() => ID) @IsUUID() taskId!: string;
  @Field(() => Int, { nullable: true }) @IsOptional() @IsInt() @Min(1) @Max(100) first?: number;
  @Field(() => String, { nullable: true }) @IsOptional() @IsString() @HasNoControlCharacters() @MaxLength(CURSOR_MAX_LENGTH) after?: string;
}
