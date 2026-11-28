import {
  Controller,
  Get,
  Post,
  Body,
  UseGuards,
  Request,
  ForbiddenException,
} from '@nestjs/common';
import { BackupService } from './backup.service';
import { AuthGuard } from '../auth/auth.guard';

@UseGuards(AuthGuard)
@Controller('backup')
export class BackupController {
  constructor(private readonly backupService: BackupService) {}

  @Get('export')
  async exportData(@Request() req: any) {
    if (req.user?.role !== 'superadmin') {
      throw new ForbiddenException('Only superadmin can export database backup');
    }
    return this.backupService.exportAll();
  }

  @Post('restore')
  async restoreData(@Body() body: any, @Request() req: any) {
    if (req.user?.role !== 'superadmin') {
      throw new ForbiddenException('Only superadmin can restore database backup');
    }
    return this.backupService.restoreAll(body);
  }
}
