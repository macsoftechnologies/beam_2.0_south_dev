import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { UploadExceptionFilter } from './upload-exception.filter';

describe('UploadExceptionFilter', () => {
  const filter = new UploadExceptionFilter();

  const createMockHost = (url: string) => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ originalUrl: url, url }),
      }),
    } as any;
    return { host, status, json };
  };

  it('returns exact incident initial-report file count message on Unexpected field - photos', () => {
    const { host, status, json } = createMockHost('/incidents/42/initial-report');
    filter.catch(new BadRequestException('Unexpected field - photos'), host);
    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      statusCode: 400,
      error: 'Bad Request',
      message:
        'Maximum 10 files are allowed for Incident Initial Report photos & attachments. Please upload 10 or fewer files.',
    });
  });

  it('returns exact incident file size message on PayloadTooLargeException', () => {
    const { host, status, json } = createMockHost('/incidents/42/initial-report');
    filter.catch(new PayloadTooLargeException('File too large'), host);
    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith({
      statusCode: 413,
      error: 'Payload Too Large',
      message:
        'One or more files exceed the maximum allowed size of 20 MB per file for Incident Management.',
    });
  });

  it('returns exact safety observations file count and size messages', () => {
    const countMock = createMockHost('/observations');
    filter.catch(new BadRequestException('Unexpected field - photos'), countMock.host);
    expect(countMock.json).toHaveBeenCalledWith({
      statusCode: 400,
      error: 'Bad Request',
      message:
        'Maximum 10 files are allowed per upload for Safety Observations. Please upload 10 or fewer files.',
    });

    const sizeMock = createMockHost('/observations/10/resolve');
    filter.catch(new PayloadTooLargeException('File too large'), sizeMock.host);
    expect(sizeMock.json).toHaveBeenCalledWith({
      statusCode: 413,
      error: 'Payload Too Large',
      message:
        'One or more files exceed the maximum allowed size of 20 MB per file for Safety Observations.',
    });
  });

  it('returns exact safety inspections and requests limits', () => {
    const siMock = createMockHost('/safety-inspections/upload-images');
    filter.catch(new PayloadTooLargeException('File too large'), siMock.host);
    expect(siMock.json).toHaveBeenCalledWith({
      statusCode: 413,
      error: 'Payload Too Large',
      message:
        'One or more files exceed the maximum allowed size of 25 MB per file for Safety Inspections.',
    });

    const reqImgMock = createMockHost('/requests/12');
    filter.catch(new BadRequestException('Unexpected field - images[]'), reqImgMock.host);
    expect(reqImgMock.json).toHaveBeenCalledWith({
      statusCode: 400,
      error: 'Bad Request',
      message:
        'Maximum 10 images are allowed per field for Work Permits / Requests. Please upload 10 or fewer images.',
    });

    const reqEditMock = createMockHost('/requests/files');
    filter.catch(new BadRequestException('Unexpected field - rams_file[]'), reqEditMock.host);
    expect(reqEditMock.json).toHaveBeenCalledWith({
      statusCode: 400,
      error: 'Bad Request',
      message:
        'Maximum 20 RAMS files are allowed per upload for Work Permits / Requests. Please upload 20 or fewer files.',
    });
  });

  it('passes through unrelated HttpExceptions unchanged', () => {
    const { host, status, json } = createMockHost('/incidents/1');
    filter.catch(new BadRequestException('Custom validation failed'), host);
    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Custom validation failed',
    });
  });
});
