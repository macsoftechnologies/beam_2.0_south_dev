import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService - Development Random OTP Login', () => {
  let authService: AuthService;
  let mockUsersService: any;
  let mockJwtService: any;
  let mockOtpService: any;
  let mockRedisCacheService: any;
  let mockEmailService: any;
  let mockSmsService: any;
  let mockEmployeeRepo: any;

  beforeEach(() => {
    mockUsersService = {
      findById: jest.fn(),
      clearOtp: jest.fn().mockResolvedValue({ affected: 1 }),
      updatePassword: jest.fn().mockResolvedValue(true),
    };
    mockJwtService = {
      sign: jest.fn().mockReturnValue('mock-jwt-token'),
    };
    mockOtpService = {};
    mockRedisCacheService = {};
    mockEmailService = {};
    mockSmsService = {};
    mockEmployeeRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 10,
        departId: 2,
        subContId: null,
        companyName: 'SafeSiteWorks',
        obserId: null,
        moduleAccess: 'permit-to-work',
      }),
      query: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    authService = new AuthService(
      mockUsersService,
      mockJwtService,
      mockOtpService,
      mockRedisCacheService,
      mockEmailService,
      mockSmsService,
      mockEmployeeRepo,
    );
  });

  it('allows login with any random 6-digit OTP when user has an active OTP session', async () => {
    mockUsersService.findById.mockResolvedValue({
      id: 1,
      username: 'devuser',
      userType: 'Admin',
      typeId: 1,
      empId: 10,
      otp: '482910',
    });

    const result = await authService.verifyOtp({ user_id: 1, otp: '123456' });

    expect(result.statusCode).toBe(200);
    expect(result.access_token).toBe('mock-jwt-token');
    expect(mockUsersService.clearOtp).toHaveBeenCalledWith(1);
    expect(mockJwtService.sign).toHaveBeenCalledWith({ sub: 1, username: 'devuser' });
  });

  it('rejects verifyOtp when no active OTP session exists', async () => {
    mockUsersService.findById.mockResolvedValue({
      id: 1,
      username: 'devuser',
      otp: '',
    });

    await expect(authService.verifyOtp({ user_id: 1, otp: '123456' })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockUsersService.clearOtp).not.toHaveBeenCalled();
  });

  it('rejects verifyOtp when OTP is not 6 digits', async () => {
    mockUsersService.findById.mockResolvedValue({
      id: 1,
      username: 'devuser',
      otp: '482910',
    });

    await expect(authService.verifyOtp({ user_id: 1, otp: '123' })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(authService.verifyOtp({ user_id: 1, otp: 'abcdef' })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockUsersService.clearOtp).not.toHaveBeenCalled();
  });

  it('keeps strict OTP verification for resetPasswordWithOtp and changePassword', async () => {
    mockUsersService.findById.mockResolvedValue({
      id: 1,
      username: 'devuser',
      otp: '482910',
    });

    await expect(
      authService.resetPasswordWithOtp({ user_id: 1, otp: '123456', password: 'newpassword' }),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      authService.changePassword({ id: 1, otp: '123456', password: 'newpassword' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
