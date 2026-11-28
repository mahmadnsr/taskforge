import { Field, ID, InputType } from '@nestjs/graphql';
import { IsString, IsUUID, MaxLength } from 'class-validator';
import { HasNoControlCharacters, IsNotBlank } from '../../common/validation/input-validation.js';

@InputType()
export class UpdateTaskCommentInput {
  @Field(() => ID)
  @IsUUID()
  organizationId!: string;

  @Field(() => ID)
  @IsUUID()
  taskId!: string;

  @Field(() => ID)
  @IsUUID()
  commentId!: string;

  @Field()
  @IsString()
  @IsNotBlank()
  @HasNoControlCharacters(true)
  @MaxLength(5000)
  content!: string;
}
